import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, makeDeps, seedAgent, testEnv, type CapturedLog, type TestDeps } from '../../test/helpers.js';
import { slotLabel } from '../actions/slots.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import type { RoleClient } from '../connectors/client.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type Channel, type CrmAppointmentRow, type CrmPatientRow } from '../contracts.js';
import { recordInbound, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync, runIncrementalSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import { sendThroughGate } from '../gate/gate.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import type { AppointmentType, WaitlistEntry } from '../integrations/contracts/pms.js';
import { setClockForTests } from '../lib/clock.js';
import { addDays, zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { DEFAULT_FILL_SETTINGS, getFillSettings, listOpenFills, runFillSweep, saveFillSettings, startFill, startFillSweep } from './fill.js';
import { fillText } from './texts.js';

const TODAY = '2026-11-10'; // a Tuesday; the send window is 08:00–19:00
const TOMORROW = '2026-11-11';
const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const MINUTE = 60_000;
let clockMs = phx(TODAY, '10:00');

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Sent {
  channel: Channel;
  to: string;
  body: string;
}

interface Rig {
  mocks: RunningMocks;
  deps: TestDeps;
  db: Db;
  pms: RoleClient<'pms'>;
  sent: Sent[];
  log: CapturedLog;
}

/** The gate's registry with a fake SMS provider (the gate stays the one that asks). */
function withFakes(inner: ChannelRegistry, sent: Sent[]): ChannelRegistry {
  const sms: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ channel: 'sms', to, body: content.body });
      return { provider_message_id: `sms_${sent.length}` };
    },
  };
  return { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

const FILL_SCENARIO = {
  key: 'cancellation_fill',
  title: 'Cancellation → fill the gap',
  when_applies: 'A visit was cancelled in Dentrix and its time can go to the waitlist.',
  steps: '1. Offer the time to the best waitlist matches.',
  policy: 'auto',
  team_key: 'front_office',
} as const;

async function rig(o: { at?: number } = {}): Promise<Rig> {
  clockMs = o.at ?? phx(TODAY, '10:00');
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const log = captureLogger();
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const { deps, tmp } = makeDeps({ env, log: log.log });
  const real = deps.connectors;
  cleanups.push(async () => {
    await real.close();
    tmp.cleanup();
  });
  seedConnectorsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(deps)).ok).toBe(true);
  const sent: Sent[] = [];
  deps.channels = withFakes(deps.channels, sent);
  createTeam(tmp.db, { key: 'front_office', name: 'Front office' });
  upsertScenario(tmp.db, ScenarioInput.parse(FILL_SCENARIO));
  // Only the tests' own invented entries are on the waitlist.
  for (const w of mocks.store.list<WaitlistEntry>('waitlist')) mocks.store.remove('waitlist', w.id);
  return { mocks, deps, db: tmp.db, pms: real.forRole('pms') as RoleClient<'pms'>, sent, log };
}

// ───────────── the dataset, the waitlist and Dentrix ─────────────

/** Tomorrow's live visit of a type, the latest of the day: the one a test cancels. */
function visitToCancel(r: Rig, type: AppointmentType = 'prophy', skip = 0): CrmAppointmentRow {
  const v = r.db
    .prepare("SELECT * FROM crm_appointments WHERE date = ? AND type = ? AND status IN ('scheduled', 'confirmed') ORDER BY start DESC, id LIMIT 1 OFFSET ?")
    .get(TOMORROW, type, skip) as CrmAppointmentRow | undefined;
  if (!v) throw new Error('no such visit in the dataset');
  return v;
}

/** Active patients on file for a number of their own, in a language, with no visit to come. */
function freePatients(r: Rig, n: number, o: { lang?: 'en' | 'es'; skip?: number } = {}): CrmPatientRow[] {
  const rows = r.db
    .prepare(
      `SELECT * FROM crm_patients p WHERE status = 'active' AND preferred_language = ? AND phone IS NOT NULL
         AND phone IN (SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) = 1)
         AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date >= ? AND a.status != 'cancelled')
       ORDER BY id LIMIT ? OFFSET ?`,
    )
    .all(o.lang ?? 'en', TODAY, n, o.skip ?? 0) as CrmPatientRow[];
  if (rows.length < n) throw new Error('not enough patients in the dataset');
  return rows;
}

let entrySeq = 0;
/** An invented waitlist entry; each one listed is newer than the last. */
function onList(r: Rig, p: CrmPatientRow, over: Partial<WaitlistEntry> = {}): WaitlistEntry {
  entrySeq += 1;
  const e: WaitlistEntry = {
    id: `wl_t${String(entrySeq).padStart(3, '0')}`,
    patient_id: p.id,
    appointment_type: 'prophy',
    provider_id: null,
    preferred_days: [],
    preferred_from: null,
    preferred_to: null,
    emergency: false,
    created_at: new Date(phx('2026-09-01', '09:00') + entrySeq * MINUTE).toISOString(),
    note: null,
    ...over,
  };
  r.mocks.store.put('waitlist', e.id, e);
  return e;
}

/** A cancellation in Dentrix, and the mirror's next sync. */
async function cancel(r: Rig, appointmentId: string): Promise<void> {
  const done = await r.pms.call('cancel_appointment', { appointment_id: appointmentId, reason: 'patient', idempotency_key: `test_cancel:${appointmentId}` });
  expect(done.ok).toBe(true);
  expect((await runIncrementalSync(r.deps)).ok).toBe(true);
}

/** The first sweep marks when fills began; the cancellation comes a second later. */
async function cancelAfterStart(r: Rig, appointmentId: string): Promise<void> {
  await runFillSweep(r.deps);
  clockMs += 1_000;
  await cancel(r, appointmentId);
}

interface FillRecord {
  id: number;
  ref: string;
  appointment_id: string | null;
  patient_id: string | null;
  date: string;
  start: string;
  end: string;
  provider_id: string;
  type: string;
  state: string;
  reason: string | null;
  round: number;
  retry_at: string | null;
}
interface OfferRecord {
  id: number;
  fill_id: number;
  entry_id: string;
  patient_id: string;
  conversation_id: number | null;
  round: number;
  rank: number;
  slot: string;
  moves: string | null;
  lang: string;
  state: string;
  expires_at: string | null;
}
const fills = (r: Rig): FillRecord[] => r.db.prepare('SELECT * FROM waitlist_fills ORDER BY id').all() as FillRecord[];
const offers = (r: Rig, fillId?: number): OfferRecord[] =>
  (fillId === undefined
    ? r.db.prepare('SELECT * FROM waitlist_offers ORDER BY id').all()
    : r.db.prepare('SELECT * FROM waitlist_offers WHERE fill_id = ? ORDER BY id').all(fillId)) as OfferRecord[];
const providerName = (r: Rig, id: string): string => r.db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck().get(id) as string;
const offerText = (r: Rig, v: Pick<CrmAppointmentRow, 'date' | 'start' | 'provider_id'>, lang: 'en' | 'es' = 'en'): string =>
  fillText('OFFER', lang, { label: slotLabel(v, providerName(r, v.provider_id), lang) });
const offersSent = (r: Rig): Sent[] => r.sent.filter((s) => s.body.startsWith('An earlier time opened') || s.body.startsWith('Se abrió'));
const phones = (ps: readonly CrmPatientRow[]): string[] => ps.map((p) => p.phone as string);

describe('cancellation fill', () => {
  it('a visit cancelled in Dentrix offers its time to the top three matches within one sweep', async () => {
    const r = await rig();
    const v = visitToCancel(r);
    const [p0, p1, p2, p3, p4] = freePatients(r, 5) as [CrmPatientRow, CrmPatientRow, CrmPatientRow, CrmPatientRow, CrmPatientRow];
    onList(r, p0);
    onList(r, p1, { emergency: true });
    onList(r, p2, { provider_id: v.provider_id });
    onList(r, p3);
    // Wants the dentist: never this hygiene hour.
    onList(r, p4, { provider_id: 'prov_ashtiani' });
    await cancelAfterStart(r, v.id);

    expect(await runFillSweep(r.deps)).toEqual({ started: 1, offered: 3, closed: 0 });
    expect(fills(r)).toEqual([
      expect.objectContaining({
        ref: `appt:${v.id}`,
        appointment_id: v.id,
        patient_id: v.patient_id,
        date: TOMORROW,
        start: v.start,
        end: v.end,
        provider_id: v.provider_id,
        type: 'prophy',
        state: 'offering',
        reason: null,
        round: 1,
        retry_at: null,
      }),
    ]);
    const made = offers(r);
    expect(made.map((o) => [o.patient_id, o.round, o.rank, o.state, o.lang, o.moves])).toEqual([
      [p1.id, 1, 1, 'sent', 'en', null],
      [p2.id, 1, 2, 'sent', 'en', null],
      [p0.id, 1, 3, 'sent', 'en', null],
    ]);
    expect(JSON.parse(made[0]!.slot)).toMatchObject({ date: TOMORROW, start: v.start, end: v.end, provider_id: v.provider_id });
    expect(r.sent.map((s) => [s.to, s.body])).toEqual(phones([p1, p2, p0]).map((to) => [to, offerText(r, v)]));
    // Each through the gate as the workflow's proactive send, keyed by its offer.
    const log = r.db.prepare('SELECT client_ref, conversation_id, kind, author_kind, workflow_key, priority, outcome FROM send_log ORDER BY id').all();
    expect(log).toEqual(
      made.map((o) => ({
        client_ref: `offer:${o.id}`,
        conversation_id: o.conversation_id,
        kind: 'proactive',
        author_kind: 'workflow',
        workflow_key: 'waitlist_offer',
        priority: 'waitlist_offer',
        outcome: 'sent',
      })),
    );
    expect(listOpenFills(r.db, TOMORROW)).toEqual([
      {
        id: fills(r)[0]!.id,
        ref: `appt:${v.id}`,
        appointment_id: v.id,
        date: TOMORROW,
        start: v.start,
        end: v.end,
        provider_id: v.provider_id,
        type: 'prophy',
        state: 'offering',
        reason: null,
        offers: [
          { patient_id: p1.id, rank: 1, state: 'sent' },
          { patient_id: p2.id, rank: 2, state: 'sent' },
          { patient_id: p0.id, rank: 3, state: 'sent' },
        ],
      },
    ]);
    expect(listOpenFills(r.db, TODAY)).toEqual([]);

    // The next sweep has nothing to send: the offers are out.
    clockMs += 30_000;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    expect(r.sent).toHaveLength(3);
    // Logs carry ids and states only.
    const lines = r.log.text();
    for (const p of [p0, p1, p2]) {
      expect(lines).not.toContain(p.phone);
      expect(lines).not.toContain(p.first_name);
    }
  });

  it('visits already cancelled before fills began are never offered', async () => {
    const r = await rig();
    const [first, second] = [visitToCancel(r), visitToCancel(r, 'prophy', 1)];
    for (const p of freePatients(r, 3)) onList(r, p);
    // Cancelled before the first sweep, as the dataset's own cancelled visits were.
    await cancel(r, first.id);
    clockMs += 1_000;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    clockMs += 30_000;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    expect(fills(r)).toEqual([]);
    expect(r.sent).toEqual([]);

    // One cancelled after fills began is.
    clockMs += 1_000;
    await cancel(r, second.id);
    expect(await runFillSweep(r.deps)).toMatchObject({ started: 1, offered: 3 });
    expect(fills(r).map((f) => f.ref)).toEqual([`appt:${second.id}`]);
  });

  it('no fill while the cancellation scenario is not auto', async () => {
    const r = await rig();
    const v = visitToCancel(r);
    for (const p of freePatients(r, 3)) onList(r, p);
    upsertScenario(r.db, ScenarioInput.parse({ ...FILL_SCENARIO, policy: 'draft' }));
    await cancelAfterStart(r, v.id);
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    upsertScenario(r.db, ScenarioInput.parse({ ...FILL_SCENARIO, enabled: false }));
    clockMs += 30_000;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    r.db.prepare("DELETE FROM scenarios WHERE key = 'cancellation_fill'").run();
    clockMs += 30_000;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    expect(fills(r)).toEqual([]);
    expect(r.sent).toEqual([]);

    // Auto again: the visit, cancelled after fills began, is offered now.
    upsertScenario(r.db, ScenarioInput.parse(FILL_SCENARIO));
    clockMs += 30_000;
    expect(await runFillSweep(r.deps)).toMatchObject({ started: 1, offered: 3 });
  });

  it('a time starting within the lead time is not offered', async () => {
    const r = await rig();
    const v = visitToCancel(r);
    for (const p of freePatients(r, 3)) onList(r, p);
    await cancelAfterStart(r, v.id);
    const ahead = Math.floor((phx(v.date, v.start) - clockMs) / MINUTE);
    saveFillSettings(r.db, { ...DEFAULT_FILL_SETTINGS, min_lead_minutes: ahead + 1 });
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    expect(fills(r)).toEqual([]);
    expect(r.sent).toEqual([]);
    // Exactly the lead ahead is far enough.
    saveFillSettings(r.db, { ...DEFAULT_FILL_SETTINGS, min_lead_minutes: ahead });
    expect(await runFillSweep(r.deps)).toMatchObject({ started: 1, offered: 3 });
  });

  it('outside the send window the round waits for the window', async () => {
    const r = await rig({ at: phx(TODAY, '19:30') });
    const v = visitToCancel(r);
    const ps = freePatients(r, 3);
    for (const p of ps) onList(r, p);
    await cancelAfterStart(r, v.id);
    expect(await runFillSweep(r.deps)).toEqual({ started: 1, offered: 0, closed: 0 });
    const opens = new Date(phx(TOMORROW, '08:00')).toISOString();
    expect(fills(r).map((f) => [f.state, f.round, f.retry_at])).toEqual([['offering', 1, opens]]);
    // Held before anything was asked of the gate: no offer, no blocked message.
    expect(offers(r)).toEqual([]);
    expect(r.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(0);

    clockMs = phx(TOMORROW, '07:59');
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    expect(r.sent).toEqual([]);
    clockMs = phx(TOMORROW, '08:00');
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 3, closed: 0 });
    expect(r.sent.map((s) => s.to)).toEqual(phones(ps));
    expect(fills(r).map((f) => [f.state, f.round, f.retry_at])).toEqual([['offering', 1, null]]);
  });

  it("a cancellation before the first sweep's interval is offered: the mark is written when the job starts", async () => {
    const r = await rig();
    const v = visitToCancel(r);
    const ps = freePatients(r, 3);
    for (const p of ps) onList(r, p);
    const since = () => r.db.prepare("SELECT value FROM settings WHERE key = 'waitlist_fill_since'").pluck().get() as string | undefined;
    expect(since()).toBeUndefined();

    // The job starts; its first interval is an hour away.
    const startedAt = new Date(clockMs).toISOString();
    const job = startFillSweep(r.deps, { intervalMs: 3_600_000 });
    cleanups.push(() => job.stop());
    expect(since()).toBe(JSON.stringify(startedAt));

    // A visit is cancelled in the meantime. The first interval, when it comes, offers it.
    clockMs += 1_000;
    await cancel(r, v.id);
    clockMs += 29_000;
    expect(await runFillSweep(r.deps)).toEqual({ started: 1, offered: 3, closed: 0 });
    expect(r.sent.map((s) => s.to)).toEqual(phones(ps));
    expect(since()).toBe(JSON.stringify(startedAt));
  });

  it('a blocked candidate is replaced by the next one', async () => {
    const r = await rig();
    const v = visitToCancel(r);
    const ps = freePatients(r, 4);
    for (const p of ps) onList(r, p);
    // The best match has opted out of texts.
    r.db.prepare('INSERT INTO channel_opt_outs (channel, address, opted_out_at, pms_pending) VALUES (?, ?, ?, 0)').run('sms', ps[0]!.phone, new Date(clockMs).toISOString());
    await cancelAfterStart(r, v.id);
    expect(await runFillSweep(r.deps)).toEqual({ started: 1, offered: 3, closed: 0 });
    expect(offers(r).map((o) => [o.patient_id, o.rank, o.state])).toEqual([
      [ps[0]!.id, 1, 'blocked'],
      [ps[1]!.id, 2, 'sent'],
      [ps[2]!.id, 3, 'sent'],
      [ps[3]!.id, 4, 'sent'],
    ]);
    expect(r.sent.map((s) => s.to)).toEqual(phones(ps.slice(1)));
    expect(r.db.prepare("SELECT reason FROM send_log WHERE outcome = 'blocked'").pluck().all()).toEqual(['opted_out']);
  });

  it('round two offers the next candidates when round one comes to nothing, and there is no third round', async () => {
    const r = await rig();
    const v = visitToCancel(r);
    const ps = freePatients(r, 7);
    for (const p of ps) onList(r, p);
    await cancelAfterStart(r, v.id);
    expect(await runFillSweep(r.deps)).toEqual({ started: 1, offered: 3, closed: 0 });
    expect(r.sent.map((s) => s.to)).toEqual(phones(ps.slice(0, 3)));

    // Round one's offers expire unanswered: round two goes to the next three.
    clockMs += 61 * MINUTE;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 3, closed: 0 });
    expect(r.sent.map((s) => s.to)).toEqual(phones(ps.slice(0, 6)));
    expect(offers(r).map((o) => [o.round, o.rank, o.state])).toEqual([
      [1, 1, 'expired'],
      [1, 2, 'expired'],
      [1, 3, 'expired'],
      [2, 4, 'sent'],
      [2, 5, 'sent'],
      [2, 6, 'sent'],
    ]);

    // Round two expires too: no third round, though a candidate remains.
    clockMs += 61 * MINUTE;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 1 });
    expect(fills(r).map((f) => [f.state, f.reason, f.round])).toEqual([['unfilled', 'no_match', 2]]);
    expect(r.sent).toHaveLength(6);
    clockMs += 30_000;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 0 });
    expect(listOpenFills(r.db, TOMORROW)).toEqual([]);
  });

  it('a fill started with entries never texts a patient the card did not list, in any round', async () => {
    const r = await rig();
    const v = visitToCancel(r);
    const ps = freePatients(r, 5);
    const listed = [onList(r, ps[0]!), onList(r, ps[1]!)];
    // Not on the card, and ranked first (an emergency): only the unlimited pool would reach them.
    onList(r, ps[2]!, { emergency: true });
    onList(r, ps[3]!);
    onList(r, ps[4]!);
    await cancel(r, v.id);
    const freed = { date: v.date, start: v.start, end: v.end, provider_id: v.provider_id, type: 'prophy' as const, patient_id: v.patient_id };
    const view = await startFill(r.deps, freed, { ref: `appt:${v.id}`, entries: listed.map((e) => e.id), actor: { kind: 'system' } });

    // Round one comes to nothing: both listed patients were offered the time and let it expire.
    expect(view.offers.map((o) => [o.patient_id, o.state])).toEqual([[ps[0]!.id, 'sent'], [ps[1]!.id, 'sent']]);
    expect(phones(ps.slice(0, 2))).toEqual(r.sent.map((s) => s.to));
    clockMs += 61 * MINUTE;

    // Round two holds only approved entries not yet offered: none, so no one is texted and the fill closes.
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 0, closed: 1 });
    expect(offers(r).map((o) => [o.patient_id, o.round, o.state])).toEqual([
      [ps[0]!.id, 1, 'expired'],
      [ps[1]!.id, 1, 'expired'],
    ]);
    expect(fills(r).map((f) => [f.state, f.reason, f.round])).toEqual([['unfilled', 'no_match', 2]]);
    // The mock outbox shows only the listed patients.
    expect(r.sent.map((s) => s.to)).toEqual(phones(ps.slice(0, 2)));
  });

  it('an offer expires at the earlier of its time and the lead before the slot', async () => {
    const r = await rig();
    // Its time: an hour after it was sent.
    const v = visitToCancel(r);
    const ps = freePatients(r, 6);
    onList(r, ps[0]!);
    await cancelAfterStart(r, v.id);
    const sentAt = clockMs;
    await runFillSweep(r.deps);
    const [first] = offers(r);
    expect(first?.expires_at).toBe(new Date(sentAt + 60 * MINUTE).toISOString());
    clockMs = sentAt + 60 * MINUTE - 1;
    await runFillSweep(r.deps);
    expect(offers(r).map((o) => o.state)).toEqual(['sent']);
    clockMs = sentAt + 60 * MINUTE;
    await runFillSweep(r.deps);
    expect(offers(r).map((o) => o.state)).toEqual(['expired']);

    // The lead before the slot, when that comes first: a day to answer, but ten hours' lead before tomorrow's visit.
    saveFillSettings(r.db, { ...DEFAULT_FILL_SETTINGS, offer_minutes: 24 * 60, min_lead_minutes: 10 * 60 });
    const w = visitToCancel(r, 'extraction');
    onList(r, ps[1]!, { appointment_type: 'filling' });
    clockMs += 1_000;
    await cancel(r, w.id);
    await runFillSweep(r.deps);
    const fill = fills(r).find((f) => f.ref === `appt:${w.id}`) as FillRecord;
    const lead = phx(w.date, w.start) - 10 * 60 * MINUTE;
    expect(offers(r, fill.id).map((o) => [o.patient_id, o.expires_at])).toEqual([[ps[1]!.id, new Date(lead).toISOString()]]);
    clockMs = lead - 1;
    await runFillSweep(r.deps);
    expect(offers(r, fill.id).map((o) => o.state)).toEqual(['sent']);
    clockMs = lead;
    await runFillSweep(r.deps);
    expect(offers(r, fill.id).map((o) => o.state)).toEqual(['expired']);
    // The lead has passed: the fill is too late for another round.
    expect(fills(r).find((f) => f.id === fill.id)).toMatchObject({ state: 'unfilled', reason: 'too_late' });
  });

  it('an open-time fill that overlaps an unfinished one on the same date and provider answers it and sends nothing; two started at once make one', async () => {
    const r = await rig();
    const ps = freePatients(r, 6);
    for (const p of ps) onList(r, p);
    const hygienist = visitToCancel(r).provider_id;
    // The first open hygiene time on or after a day, as Dentrix reports it.
    const open = async (from: string) => {
      const free = await r.pms.call('get_availability', { from, to: addDays(from, 13), provider_id: hygienist, block_kinds: ['hygiene'], min_minutes: 60 });
      if (!free.ok || !free.value.free[0]) throw new Error(`no open time from ${from}: ${free.ok ? 'none' : free.code}`);
      const f = free.value.free[0];
      const date = f.date;
      const start = Number(f.start.slice(0, 2)) * 60 + Number(f.start.slice(3, 5));
      const at = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      return { date, start: at(start), end: at(start + 60), later: at(start + 15), laterEnd: at(start + 75), provider_id: hygienist, type: 'prophy' as const, patient_id: null };
    };
    const staff = { kind: 'system' } as const;
    const gap = await open(TOMORROW);
    const freed = { date: gap.date, start: gap.start, end: gap.end, provider_id: gap.provider_id, type: gap.type, patient_id: null };
    const first = await startFill(r.deps, freed, { ref: `gap:${gap.date}:${hygienist}:${gap.start}`, actor: staff });
    expect(first).toMatchObject({ ref: `gap:${gap.date}:${hygienist}:${gap.start}`, appointment_id: null, state: 'offering' });
    expect(first.offers.map((o) => o.patient_id)).toEqual(ps.slice(0, 3).map((p) => p.id));
    expect(r.sent).toHaveLength(3);

    // The same gap fifteen minutes on, as the day moves its start, is the fill already running.
    const moved = await startFill(r.deps, { ...freed, start: gap.later, end: gap.laterEnd }, { ref: `gap:${gap.date}:${hygienist}:${gap.later}`, actor: staff });
    expect(moved).toEqual(first);
    // So is the same ref.
    expect(await startFill(r.deps, freed, { ref: first.ref, actor: staff })).toEqual(first);
    expect(fills(r)).toHaveLength(1);
    expect(r.sent).toHaveLength(3);

    // Two started at once for a later day: one fill, every round limited to the entries a person approved.
    const next = await open(addDays(TOMORROW, 1));
    const nextFreed = { date: next.date, start: next.start, end: next.end, provider_id: next.provider_id, type: next.type, patient_id: null };
    const approved = [`wl_t${String(entrySeq - 1).padStart(3, '0')}`];
    const both = await Promise.all([
      startFill(r.deps, nextFreed, { ref: `gap:${next.date}:${hygienist}:${next.start}`, entries: approved, actor: staff }),
      startFill(r.deps, { ...nextFreed, start: next.later, end: next.laterEnd }, { ref: `gap:${next.date}:${hygienist}:${next.later}`, entries: approved, actor: staff }),
    ]);
    expect(both[0].id).toBe(both[1].id);
    expect(fills(r)).toHaveLength(2);
    expect(both[0].offers.map((o) => [o.patient_id, o.state])).toEqual([[ps[4]!.id, 'sent']]);
    expect(r.sent.map((s) => s.to)).toEqual(phones([...ps.slice(0, 3), ps[4]!]));
  });

  it('an offer never lands on a patient message no turn has answered: the round waits for the next sweep', async () => {
    const r = await rig();
    const v = visitToCancel(r);
    const ps = freePatients(r, 4);
    for (const p of ps) onList(r, p);
    // The second-best match wrote ten seconds ago, and nothing has answered yet.
    clockMs -= 10_000;
    const thread = recordInbound(r.db, { channel: 'sms', address: ps[1]!.phone as string, body: 'Hello, is anyone there?' }).conversation.id;
    clockMs += 10_000;
    await cancelAfterStart(r, v.id);
    expect(await runFillSweep(r.deps)).toEqual({ started: 1, offered: 0, closed: 0 });
    expect(offers(r)).toEqual([]);
    expect(r.sent).toEqual([]);
    expect(fills(r).map((f) => [f.state, f.round, f.retry_at])).toEqual([['offering', 1, new Date(clockMs).toISOString()]]);

    // Once the practice has answered it, the next sweep sends the round.
    clockMs += 5_000;
    const answer = await sendThroughGate(r.deps, { conversationId: thread, content: { body: 'Yes — how can we help?' }, author: { kind: 'assistant' }, kind: 'reply' });
    expect(answer.outcome).toBe('sent');
    clockMs += 30_000;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 3, closed: 0 });
    expect(offersSent(r).map((s) => s.to)).toEqual(phones(ps.slice(0, 3)));
    expect(fills(r).map((f) => f.retry_at)).toEqual([null]);

    // A patient message over two minutes old holds nothing: round two goes to the fourth match, who wrote three
    // minutes before it, and whom nothing answered.
    clockMs += 61 * MINUTE;
    clockMs -= 3 * MINUTE;
    recordInbound(r.db, { channel: 'sms', address: ps[3]!.phone as string, body: 'Hi' });
    clockMs += 3 * MINUTE;
    expect(await runFillSweep(r.deps)).toEqual({ started: 0, offered: 1, closed: 0 });
    expect(offersSent(r).map((s) => s.to)).toEqual(phones(ps));
  });

  it('a patient whose SMS conversation has the assistant off or paused is not offered, and the next candidate takes the place; a pause that has run out does not count', async () => {
    const r = await rig();
    const v = visitToCancel(r);
    const ps = freePatients(r, 7);
    for (const p of ps) onList(r, p);
    const thread = (p: CrmPatientRow): number => recordInbound(r.db, { channel: 'sms', address: p.phone as string, body: 'Hi' }).conversation.id;
    // As the engine pauses on a hand-off (engine.ts handOff): paused until AI_PAUSE_HOURS from now.
    const pauseAsEngine = (id: number): void => {
      const until = new Date(clockMs + r.deps.env.AI_PAUSE_HOURS * 3_600_000).toISOString();
      updateConversation(r.db, id, { assistant: 'paused', assistant_paused_until: until }, { kind: 'assistant' });
    };
    // The third match's pause began a pause's length and a minute ago: it has run out.
    clockMs -= r.deps.env.AI_PAUSE_HOURS * 3_600_000 + MINUTE;
    pauseAsEngine(thread(ps[2]!));
    clockMs += r.deps.env.AI_PAUSE_HOURS * 3_600_000 + MINUTE;
    // The best match: staff switched the assistant off. The second: the assistant paused ten minutes ago.
    clockMs -= 10 * MINUTE;
    const staff = seedAgent(r.db, { first_name: 'Odessa', last_name: 'Tester' });
    updateConversation(r.db, thread(ps[0]!), { assistant: 'off' }, { kind: 'staff', id: staff.id });
    pauseAsEngine(thread(ps[1]!));
    clockMs += 10 * MINUTE;

    await cancelAfterStart(r, v.id);
    expect(await runFillSweep(r.deps)).toEqual({ started: 1, offered: 3, closed: 0 });
    expect(offersSent(r).map((s) => s.to)).toEqual(phones(ps.slice(2, 5)));

    // A pause that starts after the fill counts too: it is asked each time a round's candidates are ranked.
    pauseAsEngine(thread(ps[5]!));
    clockMs += 61 * MINUTE;
    await runFillSweep(r.deps);
    expect(offers(r).map((o) => [o.patient_id, o.state])).toEqual([
      [ps[2]!.id, 'expired'],
      [ps[3]!.id, 'expired'],
      [ps[4]!.id, 'expired'],
      [ps[6]!.id, 'sent'],
    ]);
    expect(offersSent(r).map((s) => s.to)).toEqual(phones([ps[2]!, ps[3]!, ps[4]!, ps[6]!]));
  });

  it('the settings fall back to the default when unset or invalid', () => {
    const { deps, tmp } = makeDeps();
    cleanups.push(() => tmp.cleanup());
    expect(getFillSettings(deps.db)).toEqual(DEFAULT_FILL_SETTINGS);
    deps.db.prepare("INSERT INTO settings (key, value) VALUES ('waitlist_fill', '{\"offers_per_round\":0}')").run();
    expect(getFillSettings(deps.db)).toEqual(DEFAULT_FILL_SETTINGS);
    deps.db.prepare("UPDATE settings SET value = 'not json' WHERE key = 'waitlist_fill'").run();
    expect(getFillSettings(deps.db)).toEqual(DEFAULT_FILL_SETTINGS);
    saveFillSettings(deps.db, { offers_per_round: 2, max_rounds: 3, offer_minutes: 30, min_lead_minutes: 120 });
    expect(getFillSettings(deps.db)).toEqual({ offers_per_round: 2, max_rounds: 3, offer_minutes: 30, min_lead_minutes: 120 });
    expect(() => saveFillSettings(deps.db, { ...DEFAULT_FILL_SETTINGS, max_rounds: 0 })).toThrow();
  });
});
