import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import type { ConnectorErrorCode } from '../connectors/client.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type ConversationRow, type ExceptionActionResult, type ExceptionView } from '../contracts.js';
import { getConversation, listEvents, updateConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { eventText, nameLookup } from '../inbox/timeline.js';
import { runFullSync } from '../crm/sync.js';
import type { PatientDocument } from '../integrations/contracts/pms.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { now as clockNow, setClockForTests } from '../lib/clock.js';
import { addDays, weekdayOf, zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { referralModule } from '../mocks/referral/module.js';
import { WORKFLOW_SEEDS } from '../workflows/seeds.js';
import { getWorkflow, seedWorkflows } from '../workflows/store.js';
import type { WorkflowSeed } from '../workflows/types.js';
import { EXCEPTION_CHECKS } from './checks.js';
import { settingsOf } from './engine.js';
import { REFERRALS_SEED, referralSend, referralSettings, referralsFor, scheduleDays, startReferral } from './referrals.js';
import { exceptionLive } from './live.js';
import { runAction } from './run.js';
import { getCheck, upsertCheck } from './store.js';
import { findException, exceptionView } from './view.js';

// Tuesday 2026-11-10 10:00 practice time. The practice is open 07:30-16:30 on weekdays.
const T0 = '2026-11-10T17:00:00.000Z';
// Invented words that appear nowhere else: a log line, an audit detail or an event that holds one has leaked.
const FIRST = 'Brindlewick';
const LAST = 'Oakhollow';
const REASON = 'Wobblesnatch swelling beside tooth fourteen, please assess for a root canal';
const PPO = 'p_f001';
const AHC = 'p_f002';
const NOINS = 'p_f003';
const OWNER = { kind: 'owner' } as const;
const ACTOR = { kind: 'break_glass' } as const;

const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
let nowMs = Date.parse(T0);
const move = (date: string, time: string): void => {
  nowMs = at(date, time).getTime();
  setClockForTests(() => nowMs);
};

let restore: (() => void) | undefined;
let mocksUp: RunningMocks | undefined;
let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  await mocksUp?.close();
  mocksUp = undefined;
  restore?.();
  restore = undefined;
});

const person = (id: string, plan: 'ppo' | 'hmo' | 'ahcccs' | 'va' | null): Patient => ({
  id,
  first_name: FIRST,
  last_name: LAST,
  date_of_birth: '1984-03-02',
  phone: null,
  email: `${id}@example.com`,
  household_id: null,
  preferred_channel: 'sms',
  preferred_language: 'en',
  contact_prefs: { sms: true, email: true, phone: true },
  insurance: plan ? { carrier: 'Delta Dental', plan_type: plan, member_id_last4: '4821' } : null,
  recall_type: null,
  recall_due: null,
  last_visit: null,
  medical_alert: false,
  status: 'active',
  created_at: '2024-01-01T10:00:00.000Z',
  updated_at: '2024-01-01T10:00:00.000Z',
});

const doc = (id: string, patient: string, kind: PatientDocument['kind'], created_on: string): PatientDocument => ({ id, patient_id: patient, kind, title: `Chart ${id}`, created_on });

type Answer = { ok: true; value: unknown } | { ok: false; code: ConnectorErrorCode };
interface Script {
  /** every call the app made to the referral network: the tool and, when it names one, the referral */
  calls: { tool: string; referral?: string }[];
  /** the answer replayed for a referral's status, whatever the mock says now (captured from the mock earlier) */
  held: Map<string, unknown>;
  /** wraps the real send: a test makes its answer lost or refused */
  send: ((real: () => Promise<Answer>) => Promise<Answer>) | null;
  /** what the row looked like when send_referral was called */
  atSend: { state: string; leased: boolean }[];
}

interface Rig {
  deps: TestDeps;
  mocks: RunningMocks;
  script: Script;
  tick(date: string, time: string): Promise<void>;
  start(over?: { patient?: string; urgency?: 'routine' | 'urgent'; reason?: string | null; specialty?: 'endodontics' | 'oral_surgery' }): { view: ReturnType<typeof startReferral>; item: ConversationRow };
  act(item: number, name: string, input?: Record<string, unknown>, dry?: boolean): Promise<ExceptionActionResult>;
  ok(item: number, name: string, input?: Record<string, unknown>): Promise<Extract<ExceptionActionResult, { ok: true }>>;
  view(item: number): Promise<ExceptionView>;
  /** choose and send, as a person does */
  send(item: number, specialist: string, documents?: string[]): Promise<void>;
  rows(): { id: number; ref: string; state: string; reason: string | null; conversation_id: number | null; checked_at: string | null; lease_until: number | null; data: Record<string, unknown> }[];
  items(): ConversationRow[];
  counts(): Record<string, number>;
  /** what the mock network says of a referral at a given practice time, then puts the clock back */
  statusAt(referral: string, date: string, time: string): Promise<{ status: string; appointment_date: string | null; updated_at: string }>;
  referrals(): { id: string; patient_id: string; specialist_id: string; reason: string; urgency: string; document_ids: string[] }[];
}

async function rig(opts: { pad?: number; seed?: WorkflowSeed } = {}): Promise<Rig> {
  restore = freezeClock(T0);
  nowMs = Date.parse(T0);
  const mocks = (mocksUp = await startMocks({ modules: [dentrixModule, referralModule] }));
  // The mock's own seeded patients and chart would be subjects too: only the invented ones remain.
  for (const kind of ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']) {
    for (const d of mocks.store.list<{ id?: string; patient_id?: string }>(kind)) mocks.store.remove(kind, (d.id ?? d.patient_id) as string);
  }
  mocks.store.put('patient', PPO, person(PPO, 'ppo'));
  mocks.store.put('patient', AHC, person(AHC, 'ahcccs'));
  mocks.store.put('patient', NOINS, person(NOINS, null));
  for (const d of [
    doc('doc_x1', PPO, 'xray', '2026-10-01'),
    doc('doc_x2', PPO, 'xray', '2026-11-02'),
    doc('doc_l1', PPO, 'referral_letter', '2026-10-20'),
    doc('doc_c1', PPO, 'consent', '2026-11-05'),
    doc('doc_i1', PPO, 'insurance_card', '2026-11-06'),
    doc('doc_x3', AHC, 'xray', '2026-11-02'),
    doc('doc_x4', NOINS, 'xray', '2026-11-02'),
  ]) {
    mocks.store.put('document', d.id, d);
  }
  // Referral ids are `ref_` and a count: with one already on the network the next is ref_0002. By the mock's seeded hash
  // ref_0001 is declined once it has been looked at, and ref_0002 is not (checked by `fateOf` below before it is used).
  for (let i = 0; i < (opts.pad ?? 0); i++) mocks.store.put('referral', `ref_pad${i}`, { id: `ref_pad${i}` });

  const env = testEnv({
    SEED_CONNECTORS: 'mocks',
    MOCKS_URL: mocks.url,
    MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
    MOCK_REFERRAL_NETWORK_TOKEN: mocks.token('referral_network'),
  });
  made = makeDeps({ env });
  const { deps } = made;
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(deps)).ok).toBe(true);
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  expect(seedWorkflows(deps.db, 'atlantic', [opts.seed ?? REFERRALS_SEED]).written).toEqual(['referrals']);

  const script: Script = { calls: [], held: new Map(), send: null, atSend: [] };
  const real = deps.connectors;
  deps.connectors = {
    ...real,
    forRole: ((role: Parameters<typeof real.forRole>[0]) => {
      const client = real.forRole(role);
      if (role !== 'referral_network' || client === null) return client;
      return {
        ...client,
        call: async (tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Answer> => {
          const referral = typeof args.referral_id === 'string' ? args.referral_id : undefined;
          script.calls.push({ tool, ...(referral ? { referral } : {}) });
          const live = (): Promise<Answer> => (client.call as (t: string, a: unknown, s?: AbortSignal) => Promise<Answer>)(tool, args, signal);
          if (tool === 'get_referral_status' && referral && script.held.has(referral)) return { ok: true, value: script.held.get(referral) };
          if (tool === 'send_referral') {
            const row = deps.db.prepare("SELECT state, lease_until FROM exception_checks WHERE check_key = 'referrals' ORDER BY id DESC LIMIT 1").get() as { state: string; lease_until: number | null };
            script.atSend.push({ state: row.state, leased: row.lease_until !== null });
            if (script.send) return script.send(live);
          }
          return live();
        },
      };
    }) as typeof real.forRole,
  };

  const r: Rig = {
    deps,
    mocks,
    script,
    async tick(date, time) {
      move(date, time);
      await deps.scheduler.tick();
    },
    start(over = {}) {
      const reason = over.reason === undefined ? REASON : over.reason;
      const view = startReferral(deps, { patient_id: over.patient ?? PPO, specialty: over.specialty ?? 'endodontics', urgency: over.urgency ?? 'routine', ...(reason === null ? {} : { reason }) }, ACTOR);
      expect(view.conversation_id, 'a start opens an item').not.toBeNull();
      return { view, item: getConversation(deps.db, view.conversation_id as number) as ConversationRow };
    },
    act: (item, name, input, dry = false) => runAction(deps, item, name, { ...(input ? { input } : {}), dry_run: dry }, OWNER, AbortSignal.timeout(30_000)),
    async ok(item, name, input) {
      const res = await r.act(item, name, input);
      if (!res.ok) throw new Error(`${name} refused: ${res.error}`);
      return res;
    },
    async view(item) {
      const found = findException(deps.db, item);
      if (!found) throw new Error('no such item');
      return exceptionView(deps, found, clockNow(), AbortSignal.timeout(30_000));
    },
    async send(item, specialist, documents = ['doc_x2']) {
      await r.ok(item, 'choose_specialist', { specialist_id: specialist });
      await r.ok(item, 'send', { reason: REASON, documents });
    },
    rows: () =>
      (deps.db.prepare("SELECT id, ref, state, reason, conversation_id, checked_at, lease_until, data FROM exception_checks WHERE check_key = 'referrals' ORDER BY id").all() as { data: string }[]).map((x) => ({ ...x, data: JSON.parse(x.data) as Record<string, unknown> })) as never,
    items: () =>
      (deps.db.prepare("SELECT id FROM conversations WHERE kind = 'operations' AND ops_type = 'exc_referral' ORDER BY id").pluck().all() as number[]).map((id) => getConversation(deps.db, id) as ConversationRow),
    counts: () => JSON.parse(deps.db.prepare("SELECT last_counts FROM exception_runs WHERE check_key = 'referrals' AND job = 'follow'").pluck().get() as string) as Record<string, number>,
    async statusAt(referral, date, time) {
      const back = nowMs;
      move(date, time);
      const client = new Client({ name: 'test', version: '1.0.0' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${mocks.url}/mcp/referral-network`), { requestInit: { headers: { authorization: `Bearer ${mocks.token('referral_network')}` } } }));
      try {
        return (await client.callTool({ name: 'get_referral_status', arguments: { referral_id: referral } })).structuredContent as never;
      } finally {
        await client.close();
        nowMs = back;
        setClockForTests(() => nowMs);
      }
    },
    referrals: () => mocks.store.list('referral').filter((x) => (x as { patient_id?: string }).patient_id !== undefined) as never,
  };
  return r;
}

const lines = (v: ExceptionView): Record<string, string> => Object.fromEntries(v.checklist.map((l) => [l.id, l.state]));
const detail = (v: ExceptionView, id: string): string | null => v.checklist.find((l) => l.id === id)?.detail ?? null;
const outcomes = (db: TestDeps['db'], id: number): string[] => listEvents(db, id).filter((e) => e.type === 'exception').map((e) => `${e.detail.action ? `${String(e.detail.action)}:` : ''}${String(e.detail.outcome)}`);
const open = (r: Rig): ConversationRow[] => r.items().filter((i) => i.status !== 'resolved');

/** The first weekday after a date, for a follow run on the day after an appointment. */
function nextWeekday(date: string): string {
  let d = addDays(date, 1);
  while (['sat', 'sun'].includes(weekdayOf(d))) d = addDays(d, 1);
  return d;
}

describe('referrals', () => {
  it('start opens one item for the team with the patient linked and the promise set', async () => {
    const r = await rig();
    const { view, item } = r.start();
    expect(view).toMatchObject({ state: 'draft', specialty: 'endodontics', urgency: 'routine', specialist: null, sent_at: null, appointment_date: null, updated_at: T0, conversation_id: item.id });
    expect(view.ref).toMatch(/^ref:[0-9a-f]{12}$/);
    expect(r.items()).toHaveLength(1);
    expect(item).toMatchObject({
      status: 'open',
      kind: 'operations',
      ops_type: 'exc_referral',
      ops_ref: `exc:referrals:${view.ref}`,
      title: 'Referral · Endodontics · routine',
      priority: 'normal',
      patient_id: PPO,
      promise_kind: 'due',
      // one business day from Tuesday 10:00: Wednesday 10:00
      promise_due_at: '2026-11-11T17:00:00.000Z',
      team_id: r.deps.db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get(),
    });
    expect(r.rows()).toMatchObject([{ ref: view.ref, state: 'draft', reason: null, conversation_id: item.id, data: { specialty: 'endodontics', urgency: 'routine', plan_type: 'ppo' } }]);

    // The reason is a private note on the item: the patient never sees it.
    const notes = r.deps.db.prepare("SELECT kind, direction, body FROM conversation_messages WHERE conversation_id = ?").all(item.id);
    expect(notes).toEqual([{ kind: 'note', direction: 'internal', body: REASON }]);

    // Audited with ids only, and one `exception` event for the start (beside FD-54's `raised`).
    expect(r.deps.db.prepare("SELECT action, target_kind, target_id, detail FROM audit_log WHERE action = 'exception.action'").all()).toEqual([
      { action: 'exception.action', target_kind: 'exception', target_id: String(item.id), detail: '{"check":"referrals","action":"start","outcome":"started"}' },
    ]);
    expect(outcomes(r.deps.db, item.id)).toEqual(['raised', 'start:started']);

    // The reason is in no data, audit detail, event or title.
    const everywhere = JSON.stringify([r.rows(), r.deps.db.prepare('SELECT detail FROM audit_log').all(), listEvents(r.deps.db, item.id), item.title, item.payload]);
    expect(everywhere).not.toMatch(/Wobblesnatch|fourteen|root canal/);

    // An urgent referral's item is high priority; a patient without insurance holds no plan; each start is its own referral.
    const urgent = r.start({ urgency: 'urgent', patient: NOINS, reason: null, specialty: 'oral_surgery' });
    expect(urgent.item).toMatchObject({ title: 'Referral · Oral surgery · urgent', priority: 'high', patient_id: NOINS });
    expect(r.rows().find((x) => x.ref === urgent.view.ref)?.data).toMatchObject({ plan_type: null });
    expect(r.deps.db.prepare('SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ?').pluck().get(urgent.item.id)).toBe(0);
    expect(r.items()).toHaveLength(2);
    expect(referralsFor(r.deps.db, PPO).map((x) => x.ref)).toEqual([view.ref]);
  });

  it('send needs a specialist who takes the plan; dry run previews; two concurrent sends make one referral', async () => {
    const r = await rig();
    const { item } = r.start();

    // No specialist yet: the runner answers 409 state, and the card offers no send.
    expect(await r.act(item.id, 'send', { reason: REASON, documents: ['doc_x2'] })).toMatchObject({ ok: false, error: 'state' });
    let v = await r.view(item.id);
    expect(v.actions.map((a) => a.name)).toEqual(['choose_specialist', 'cancel']);
    expect(lines(v)).toMatchObject({ specialist: 'todo', plan: 'todo', documents: 'todo', reason: 'ok', sent: 'todo' });
    // The options come from the network for the specialty and the plan, nearest first, labelled with the practice.
    const choose = v.actions.find((a) => a.name === 'choose_specialist')?.fields[0];
    expect(choose?.options).toEqual([
      { value: 'spec_endo_01', label: 'Dr. Hollis Brandtwood · Desert Ridge Endodontics', hint: '3.2 mi · takes PPO, HMO' },
      { value: 'spec_endo_02', label: 'Dr. Anika Calloway · Camelback Root Care', hint: '5.8 mi · takes PPO, HMO, AHCCCS, VA' },
      { value: 'spec_endo_03', label: 'Dr. Tomas Verhoeven · Northgate Endodontic Group', hint: '9.5 mi · takes PPO, AHCCCS' },
    ]);

    // Choosing writes nothing to the network, and a specialist the search did not offer is not saved.
    expect(await r.act(item.id, 'choose_specialist', { specialist_id: 'spec_surg_01' })).toMatchObject({ ok: true, outcome: 'not_listed' });
    expect(r.rows()[0]?.data.specialist ?? null).toBeNull();
    const chosen = await r.ok(item.id, 'choose_specialist', { specialist_id: 'spec_endo_01' });
    expect(chosen.outcome).toBe('chosen');
    expect(r.script.calls.filter((c) => c.tool === 'send_referral')).toHaveLength(0);
    expect(r.rows()[0]?.data.specialist).toEqual({ id: 'spec_endo_01', name: 'Dr. Hollis Brandtwood', practice: 'Desert Ridge Endodontics', phone: '+16025550110', distance_mi: 3.2, accepts: ['ppo', 'hmo'] });
    v = chosen.view;
    expect(lines(v)).toMatchObject({ specialist: 'ok', plan: 'ok', documents: 'todo', sent: 'todo' });
    expect(detail(v, 'specialist')).toBe('Dr. Hollis Brandtwood · Desert Ridge Endodontics · 3.2 mi');
    expect(v.actions.find((a) => a.primary)?.name).toBe('send');
    // The send form: the start reason as its default, and the chart's four kinds newest first, with the newest x-ray chosen.
    const form = v.actions.find((a) => a.name === 'send')?.fields ?? [];
    expect(form.find((f) => f.name === 'reason')).toMatchObject({ type: 'text', min: 10, max: 1000, default: REASON });
    expect(form.find((f) => f.name === 'documents')).toMatchObject({
      type: 'multi',
      default: ['doc_x2'],
      options: [
        expect.objectContaining({ value: 'doc_x2' }),
        expect.objectContaining({ value: 'doc_l1' }),
        expect.objectContaining({ value: 'doc_x1' }),
      ],
    });

    // A dry run previews and changes nothing: no referral on the network, the row as it was.
    const before = JSON.stringify(r.rows());
    const dry = await r.act(item.id, 'send', { reason: REASON, documents: ['doc_x2', 'doc_l1'] }, true);
    expect(dry).toMatchObject({
      ok: true,
      dry_run: true,
      preview: [
        { label: 'Specialist', value: 'Dr. Hollis Brandtwood, Desert Ridge Endodontics' },
        { label: 'Urgency', value: 'Routine' },
        { label: 'Documents', value: '1 x-ray, 1 referral letter' },
        { label: 'Reason', value: `${REASON.length} characters` },
      ],
    });
    // The preview says how long the reason is, never what it says (the form's own default shows it to the person who wrote it).
    expect(dry.ok ? JSON.stringify(dry.preview) : '').not.toMatch(/Wobblesnatch/);
    expect(r.script.calls.filter((c) => c.tool === 'send_referral')).toHaveLength(0);
    expect(r.referrals()).toHaveLength(0);
    expect(JSON.stringify(r.rows())).toBe(before);
    expect(r.deps.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'exception.action'").pluck().get()).toBe(3); // the start and the two chooses
    expect(getConversation(r.deps.db, item.id)?.status).toBe('open');

    // Two sends at once: one acts, the other finds the item busy. One referral reaches the network.
    const [a, b] = await Promise.all([r.act(item.id, 'send', { reason: REASON, documents: ['doc_x2', 'doc_l1'] }), r.act(item.id, 'send', { reason: REASON, documents: ['doc_x2', 'doc_l1'] })]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((x) => !x.ok)).toMatchObject({ error: 'busy' });
    expect(r.referrals()).toMatchObject([{ id: 'ref_0001', patient_id: PPO, specialist_id: 'spec_endo_01', reason: REASON, urgency: 'routine', document_ids: ['doc_x2', 'doc_l1'] }]);
    // The row was `submitting` with the lease held while the network was called, and is `sent` after.
    expect(r.script.atSend).toEqual([{ state: 'submitting', leased: true }]);
    expect(r.rows()[0]).toMatchObject({ state: 'sent', lease_until: null, data: { referral_id: 'ref_0001', sent_at: T0, document_ids: ['doc_x2', 'doc_l1'] } });
    // The item is resolved: the referral now waits on the specialist.
    expect(getConversation(r.deps.db, item.id)?.status).toBe('resolved');
    expect(outcomes(r.deps.db, item.id)).toEqual(['raised', 'start:started', 'choose_specialist:not_listed', 'choose_specialist:chosen', 'sent', 'send:sent']);
    expect(r.deps.db.prepare("SELECT detail FROM audit_log WHERE action = 'exception.action' ORDER BY id DESC LIMIT 1").pluck().get()).toBe('{"check":"referrals","action":"send","outcome":"sent"}');
    expect(referralsFor(r.deps.db, PPO)[0]).toMatchObject({ state: 'sent', sent_at: T0, specialist: { id: 'spec_endo_01', name: 'Dr. Hollis Brandtwood', practice: 'Desert Ridge Endodontics' } });
    // Nothing else lets it go twice.
    expect(await r.act(item.id, 'send', { reason: REASON, documents: ['doc_x2'] })).toMatchObject({ ok: false, error: 'not_found' });

    // The plan: a patient on AHCCCS is offered the specialists who take it, and one who does not is refused.
    const ahc = r.start({ patient: AHC });
    const options = (await r.view(ahc.item.id)).actions.find((x) => x.name === 'choose_specialist')?.fields[0]?.options?.map((o) => o.value);
    expect(options).toEqual(['spec_endo_02', 'spec_endo_03']);
    expect(await r.act(ahc.item.id, 'choose_specialist', { specialist_id: 'spec_endo_01' })).toMatchObject({ ok: true, outcome: 'not_listed' });
    await r.ok(ahc.item.id, 'choose_specialist', { specialist_id: 'spec_endo_03' });
    // A saved specialist that does not take the plan (listing changed since) is never sendable: 409 state, plan line failed.
    const row = r.rows().find((x) => x.ref === ahc.view.ref);
    upsertCheck(r.deps.db, { check_key: 'referrals', ref: ahc.view.ref, patient_id: AHC, state: 'draft', data: { ...row?.data, specialist: { ...(row?.data.specialist as object), accepts: ['ppo'] } } });
    expect(await r.act(ahc.item.id, 'send', { reason: REASON, documents: ['doc_x3'] })).toMatchObject({ ok: false, error: 'state' });
    const stale = await r.view(ahc.item.id);
    expect(lines(stale)).toMatchObject({ specialist: 'ok', plan: 'failed' });
    expect(detail(stale, 'plan')).toBe("Doesn't take AHCCCS");
    expect(stale.actions.map((x) => x.name)).not.toContain('send');
    // A patient with no insurance has no plan line to fail.
    const none = r.start({ patient: NOINS });
    await r.ok(none.item.id, 'choose_specialist', { specialist_id: 'spec_endo_01' });
    expect(lines(await r.view(none.item.id))).toMatchObject({ plan: 'na' });
    // The patient's plan changes in Dentrix after a specialist was chosen: the send itself is checked against the mirror.
    const late = r.start({ patient: PPO });
    await r.ok(late.item.id, 'choose_specialist', { specialist_id: 'spec_endo_01' });
    r.deps.db.prepare("UPDATE crm_patients SET insurance_plan_type = 'ahcccs' WHERE id = ?").run(PPO);
    expect(lines(await r.view(late.item.id))).toMatchObject({ plan: 'failed' });
    const calls = r.script.calls.length;
    expect(await r.act(late.item.id, 'send', { reason: REASON, documents: ['doc_x2'] })).toMatchObject({ ok: true, outcome: 'plan_not_taken' });
    expect(r.script.calls.filter((c) => c.tool === 'send_referral')).toHaveLength(1);
    expect(r.script.calls.length).toBeGreaterThanOrEqual(calls);
    expect(r.rows().find((x) => x.ref === late.view.ref)?.state).toBe('draft');
    expect(getConversation(r.deps.db, late.item.id)?.status).toBe('open');
  });

  it('send refuses a document that is not on the chart and a reason that is too short', async () => {
    const r = await rig();
    const { item } = r.start();
    await r.ok(item.id, 'choose_specialist', { specialist_id: 'spec_endo_01' });
    for (const input of [
      { reason: 'short', documents: ['doc_x2'] },
      { reason: REASON, documents: [] },
      { reason: REASON, documents: ['doc_x2'], extra: 1 },
      { reason: REASON },
    ]) {
      expect(await r.act(item.id, 'send', input)).toMatchObject({ ok: false, error: 'invalid' });
    }
    // The error names fields, never the value.
    const bad = await r.act(item.id, 'send', { reason: 'short', documents: ['doc_x2'] });
    expect(bad).toEqual({ ok: false, error: 'invalid', message: 'invalid: reason' });
    // A consent form is not one of the four kinds, a stranger's document is not on this chart.
    for (const documents of [['doc_c1'], ['doc_x3'], ['doc_x2', 'doc_nope']]) {
      expect(await r.act(item.id, 'send', { reason: REASON, documents })).toMatchObject({ ok: true, outcome: 'document_not_found' });
    }
    expect(r.script.calls.filter((c) => c.tool === 'send_referral')).toHaveLength(0);
    expect(r.rows()[0]?.state).toBe('draft');
  });

  it('a dry run that would not go answers a preview that says why, and writes nothing', async () => {
    const r = await rig();
    const { item } = r.start();
    const snapshot = (): string =>
      JSON.stringify([r.rows(), listEvents(r.deps.db, item.id), r.deps.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get(), r.script.calls.filter((c) => c.tool === 'send_referral').length]);
    const shown = async (name: string, input: Record<string, unknown>): Promise<unknown> => {
      const before = snapshot();
      const dry = await r.act(item.id, name, input, true);
      expect(dry.ok, `${name} dry run answers ok`).toBe(true);
      expect(snapshot(), `${name} dry run writes nothing`).toBe(before);
      return dry.ok ? dry.preview : null;
    };

    const previews: Record<string, unknown> = {};
    // A specialist the network did not offer for this specialty.
    previews.not_listed = await shown('choose_specialist', { specialist_id: 'spec_surg_01' });
    await r.ok(item.id, 'choose_specialist', { specialist_id: 'spec_endo_01' });
    // A document that is not on the chart.
    previews.document_not_found = await shown('send', { reason: REASON, documents: ['doc_nope'] });
    // A plan that changed since the choice, to one the specialist does not take.
    r.deps.db.prepare("UPDATE crm_patients SET insurance_plan_type = 'ahcccs' WHERE id = ?").run(PPO);
    previews.plan_not_taken = await shown('send', { reason: REASON, documents: ['doc_x2'] });
    expect(r.script.calls.filter((c) => c.tool === 'send_referral')).toHaveLength(0);

    // No specialist at all: the runner's `when` refuses before this is reached (409 state), so the action's own guard is called directly.
    const bare = r.start();
    expect(await r.act(bare.item.id, 'send', { reason: REASON, documents: ['doc_x2'] }, true)).toMatchObject({ ok: false, error: 'state' });
    const row = getCheck(r.deps.db, 'referrals', bare.view.ref);
    const asked = await referralSend.run({ deps: r.deps, row: row as never, item: bare.item, actor: ACTOR, dryRun: true, now: clockNow(), signal: AbortSignal.timeout(30_000) }, { reason: REASON, documents: ['doc_x2'] });
    previews.no_specialist = asked.preview ?? null;

    expect(previews).toEqual({
      not_listed: [{ label: 'Not saved', value: 'The network does not offer this specialist' }],
      document_not_found: [{ label: 'Not sent', value: 'A document is no longer on the chart' }],
      plan_not_taken: [{ label: 'Not sent', value: "The specialist doesn't take the patient's plan" }],
      no_specialist: [{ label: 'Not sent', value: 'No specialist is chosen' }],
    });
  });

  it.each(['timeout', 'throws'] as const)('a send whose answer is lost (%s) is unknown and never retried by itself', async (lost) => {
    {
      const r = await rig();
      const { item } = r.start();
      await r.ok(item.id, 'choose_specialist', { specialist_id: 'spec_endo_02' });
      // The network took it, and the answer never came back.
      r.script.send = async (real) => {
        await real();
        if (lost === 'throws') throw new Error('socket hang up');
        return { ok: false, code: 'timeout' };
      };
      const res = await r.ok(item.id, 'send', { reason: REASON, documents: ['doc_x2'] });
      expect(res.outcome).toBe('unknown');
      expect(r.rows()[0]).toMatchObject({ state: 'unknown', lease_until: null });
      expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
      expect(res.view).toMatchObject({ state: 'unknown', state_label: 'Not confirmed' });
      expect(lines(res.view)).toMatchObject({ sent: 'failed' });
      expect(detail(res.view, 'sent')).toBe("We couldn't confirm it went through. Check the portal before you try again.");
      expect(res.view.actions.map((a) => a.name)).toEqual(['send', 'cancel']);
      expect(referralsFor(r.deps.db, PPO)[0]).toMatchObject({ state: 'unknown' });
      // Never retried by itself: later runs neither send again nor follow a referral they have no id for.
      await r.tick('2026-11-10', '14:00');
      await r.tick('2026-11-11', '09:00');
      expect(r.script.calls.filter((c) => c.tool === 'send_referral')).toHaveLength(1);
      expect(r.script.calls.filter((c) => c.tool === 'get_referral_status')).toHaveLength(0);
      expect(r.rows()[0]?.state).toBe('unknown');
      expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
      // A person who has checked may send again.
      r.script.send = null;
      await r.ok(item.id, 'send', { reason: REASON, documents: ['doc_x2'] });
      expect(r.rows()[0]?.state).toBe('sent');
    }
  });

  it('a send the network refused leaves the draft as it was and answers unavailable', async () => {
    const r = await rig();
    const { item } = r.start();
    await r.ok(item.id, 'choose_specialist', { specialist_id: 'spec_endo_02' });
    const events = outcomes(r.deps.db, item.id);
    r.script.send = async () => ({ ok: false, code: 'not_found' });
    expect(await r.act(item.id, 'send', { reason: REASON, documents: ['doc_x2'] })).toMatchObject({ ok: false, error: 'unavailable' });
    expect(r.rows()[0]).toMatchObject({ state: 'draft', lease_until: null });
    expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
    expect(outcomes(r.deps.db, item.id)).toEqual(events);
  });

  it('a row left submitting by a crash becomes unknown on the next follow run', async () => {
    const r = await rig();
    const { item, view } = r.start();
    await r.ok(item.id, 'choose_specialist', { specialist_id: 'spec_endo_02' });
    const row = getCheck(r.deps.db, 'referrals', view.ref);
    upsertCheck(r.deps.db, { check_key: 'referrals', ref: view.ref, patient_id: PPO, state: 'submitting', data: row?.data ?? {} });
    await r.tick('2026-11-10', '10:30');
    expect(r.rows()[0]).toMatchObject({ state: 'unknown' });
    expect(getConversation(r.deps.db, item.id)?.status).toBe('open');
    expect(r.script.calls.filter((c) => c.tool === 'send_referral')).toHaveLength(0);
  });

  it('received and scheduled as mock time passes write events and raise nothing', async () => {
    const r = await rig({ pad: 1 });
    const { item } = r.start();
    await r.send(item.id, 'spec_endo_02');
    const id = r.rows()[0]?.data.referral_id as string;
    expect(id).toBe('ref_0002');
    // The mock's fate for this referral, asked directly: scheduled, then completed (not declined).
    const scheduled = await r.statusAt(id, '2026-11-11', '13:00');
    expect(scheduled.status).toBe('scheduled');
    const date = scheduled.appointment_date as string;

    await r.tick('2026-11-10', '11:30'); // sent at 10:00, received 12:00
    expect(r.rows()[0]).toMatchObject({ state: 'sent', checked_at: at('2026-11-10', '11:30').toISOString() });
    expect(r.counts()).toEqual({ checked: 1, failed: 0, cleared: 0 });
    await r.tick('2026-11-10', '12:30');
    expect(r.rows()[0]).toMatchObject({ state: 'received', data: { received_at: at('2026-11-10', '12:00').toISOString() } });
    await r.tick('2026-11-11', '13:00');
    expect(r.rows()[0]).toMatchObject({ state: 'scheduled', data: { appointment_date: date } });
    expect(referralsFor(r.deps.db, PPO)[0]).toMatchObject({ state: 'scheduled', appointment_date: date });
    // Each new state is an event on the latest item; nothing was raised: the one item is the start's, resolved by the send. A state
    // that closed nothing carries its own name as the action, so the live counts do not read it as a clearing.
    expect(outcomes(r.deps.db, item.id)).toEqual(['raised', 'start:started', 'choose_specialist:chosen', 'sent', 'send:sent', 'received:received', 'scheduled:scheduled']);
    expect(r.items().map((i) => i.status)).toEqual(['resolved']);
    expect(r.deps.db.prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations'").pluck().get()).toBe(1);

    // Between ticks nothing changes; the day after the appointment it is completed, which ends the row.
    const day = nextWeekday(date);
    await r.tick(day, '09:00');
    expect(r.rows()[0]).toMatchObject({ state: 'completed', data: { appointment_date: date } });
    expect(r.counts()).toMatchObject({ cleared: 1 });
    expect(outcomes(r.deps.db, item.id).slice(-1)).toEqual(['completed:completed']);
    expect(r.items().map((i) => i.status)).toEqual(['resolved']);
    // Nothing more is asked or raised once it is completed.
    const asked = r.script.calls.filter((c) => c.tool === 'get_referral_status').length;
    const checkedAt = r.rows()[0]?.checked_at;
    await r.tick(nextWeekday(day), '09:00');
    await r.tick(nextWeekday(nextWeekday(day)), '09:00');
    expect(r.script.calls.filter((c) => c.tool === 'get_referral_status')).toHaveLength(asked);
    expect(r.rows()[0]).toMatchObject({ state: 'completed', checked_at: checkedAt });
    expect(r.items()).toHaveLength(1);
  });

  it("a referral's progress is not counted as clearings in the live counts, only the events that close an item", async () => {
    const r = await rig({ pad: 1 });
    const { item } = r.start();
    await r.send(item.id, 'spec_endo_02');
    await r.tick('2026-11-10', '12:30'); // received
    await r.tick('2026-11-11', '13:00'); // scheduled
    const date = r.rows()[0]?.data.appointment_date as string;
    await r.tick(nextWeekday(date), '09:00'); // completed
    expect(r.rows()[0]?.state).toBe('completed');
    // The send closed the start's item; received, scheduled and completed found nothing left to close.
    const wf = getWorkflow(r.deps.db, 'referrals') as never;
    const live = exceptionLive(r.deps.db, wf, at('2026-11-14', '10:00'));
    expect(live).toMatchObject({ open: 0, cleared_7d: 1, by_outcome: { sent: 1 } });
    expect(Object.keys(live.by_outcome)).toEqual(['sent']);
    // The timeline reads the same words for the progress events as it did without the action.
    const names = nameLookup(r.deps.db);
    expect(listEvents(r.deps.db, item.id).filter((e) => e.type === 'exception').slice(-3).map((e) => eventText(e, names))).toEqual(['Referrals · Received', 'Referrals · Scheduled', 'Referrals · Completed']);
  });

  it('an event that closes an open call item still counts as cleared', async () => {
    const r = await rig({ pad: 1 });
    const { item } = r.start();
    await r.send(item.id, 'spec_endo_02');
    const id = r.rows()[0]?.data.referral_id as string;
    const sent = await r.statusAt(id, '2026-11-10', '10:30');
    const received = await r.statusAt(id, '2026-11-10', '12:30');
    r.script.held.set(id, sent);
    await r.tick('2026-11-11', '09:30'); // 8.5 business hours: the call item is raised
    const call = r.items()[1] as ConversationRow;
    expect(call.status).toBe('open');
    r.script.held.set(id, received);
    await r.tick('2026-11-11', '10:30'); // the network now says received: the call item closes
    expect(getConversation(r.deps.db, call.id)?.status).toBe('resolved');
    const live = exceptionLive(r.deps.db, getWorkflow(r.deps.db, 'referrals') as never, at('2026-11-12', '10:00'));
    expect(live).toMatchObject({ open: 0, cleared_7d: 2, by_outcome: { sent: 1, received: 1 } });
  });

  it('not received in a business day, or not scheduled in time, raises a call item', async () => {
    const r = await rig({ pad: 1 });
    const { item } = r.start();
    await r.send(item.id, 'spec_endo_02');
    const id = r.rows()[0]?.data.referral_id as string;
    // The network keeps saying what it said at 10:30 (sent), then what it said at 12:30 (received): captured from the mock.
    const sent = await r.statusAt(id, '2026-11-10', '10:30');
    const received = await r.statusAt(id, '2026-11-10', '12:30');
    expect([sent.status, received.status]).toEqual(['sent', 'received']);
    r.script.held.set(id, sent);

    // Eight business hours from Tuesday 10:00 is Wednesday 09:00 (the office closes at 16:30 and opens at 07:30).
    await r.tick('2026-11-10', '16:00'); // 6 hours
    await r.tick('2026-11-11', '08:30'); // 7.5 hours
    expect(r.items().filter((i) => i.status === 'open')).toHaveLength(0);
    await r.tick('2026-11-11', '09:30'); // 8.5 hours
    let items = r.items();
    expect(items).toHaveLength(2);
    const notReceived = items[1] as ConversationRow;
    expect(notReceived).toMatchObject({
      status: 'open',
      ops_type: 'exc_referral',
      title: 'Referral not received · call Camelback Root Care',
      priority: 'normal',
      patient_id: PPO,
      promise_kind: 'due',
      team_id: r.deps.db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get(),
    });
    expect(r.counts()).toEqual({ checked: 1, failed: 1, cleared: 0 });
    expect(r.rows()[0]).toMatchObject({ state: 'sent', reason: 'not_received', conversation_id: notReceived.id });
    // Staff-facing: the specialist's phone is in the item's facts, with a recheck and a cancel to act with.
    const v = await r.view(notReceived.id);
    expect(v.facts).toContainEqual({ label: 'Phone', value: '(602) 555-0111' });
    expect(v.actions.map((a) => a.name).sort()).toEqual(['cancel', 'recheck']);
    expect(lines(v)).toMatchObject({ sent: 'ok', received: 'failed' });
    // A later run raises nothing more, even once a person has closed the item by hand.
    await r.tick('2026-11-11', '10:30');
    expect(r.items()).toHaveLength(2);
    // Checking again while the network still says sent keeps the item open.
    const again = await r.ok(notReceived.id, 'recheck');
    expect(again.outcome).toBe('still_sent');
    expect(getConversation(r.deps.db, notReceived.id)?.status).toBe('open');
    updateConversation(r.deps.db, notReceived.id, { status: 'resolved' }, ACTOR);
    await r.tick('2026-11-11', '11:30');
    expect(r.items()).toHaveLength(2);
    expect(open(r)).toHaveLength(0);

    // Received at Tuesday 12:00 (told to us on Wednesday): five business days on is Tuesday 17th at 12:00.
    r.script.held.set(id, received);
    await r.tick('2026-11-11', '13:00');
    expect(r.rows()[0]).toMatchObject({ state: 'received', data: { received_at: at('2026-11-10', '12:00').toISOString() } });
    expect(r.items()).toHaveLength(2);
    await r.tick('2026-11-16', '13:00'); // 4 days
    await r.tick('2026-11-17', '11:30');
    expect(r.items()).toHaveLength(2);
    await r.tick('2026-11-17', '12:30');
    items = r.items();
    expect(items).toHaveLength(3);
    expect(items[2]).toMatchObject({ status: 'open', title: 'Referral not scheduled yet · call Camelback Root Care', priority: 'normal', patient_id: PPO });
    expect(r.rows()[0]).toMatchObject({ state: 'received', reason: 'not_scheduled' });
    await r.tick('2026-11-18', '09:30');
    expect(r.items()).toHaveLength(3);
    // It is scheduled at last: the open item is closed by it, and nothing new is raised.
    r.script.held.set(id, { status: 'scheduled', appointment_date: '2026-11-24', updated_at: at('2026-11-18', '10:00').toISOString() });
    await r.tick('2026-11-18', '10:30');
    expect(r.rows()[0]).toMatchObject({ state: 'scheduled', data: { appointment_date: '2026-11-24' } });
    expect(r.items()).toHaveLength(3);
    expect(open(r)).toHaveLength(0);
    expect(outcomes(r.deps.db, items[2]?.id as number)).toEqual(['raised', 'scheduled']);
  });

  it('the not-received wait is the setting, not a constant', async () => {
    const r = await rig({ seed: { ...REFERRALS_SEED, settings: { team_key: 'front_office', received_business_hours: 2, schedule_business_days: 1 } } });
    const { item } = r.start();
    await r.send(item.id, 'spec_endo_02');
    const id = r.rows()[0]?.data.referral_id as string;
    r.script.held.set(id, await r.statusAt(id, '2026-11-10', '10:30'));
    await r.tick('2026-11-10', '11:30'); // 1.5 hours
    expect(r.items()).toHaveLength(1);
    await r.tick('2026-11-10', '12:30'); // 2.5 hours
    expect(r.items()).toHaveLength(2);
    // And one business day to schedule, counted from the receipt at Tuesday 12:00.
    const received = await r.statusAt(id, '2026-11-10', '12:30');
    r.script.held.set(id, received);
    await r.tick('2026-11-10', '13:30');
    await r.tick('2026-11-11', '11:30');
    expect(r.items()).toHaveLength(2);
    await r.tick('2026-11-11', '12:30');
    expect(r.items().map((i) => i.title)).toEqual(['Referral · Endodontics · routine', 'Referral not received · call Camelback Root Care', 'Referral not scheduled yet · call Camelback Root Care']);
  });

  it('an urgent referral is followed in half the days, and its items are high priority', async () => {
    const r = await rig({ pad: 1 });
    const { item } = r.start({ urgency: 'urgent' });
    expect(item.priority).toBe('high');
    await r.send(item.id, 'spec_endo_02');
    const id = r.rows()[0]?.data.referral_id as string;
    const received = await r.statusAt(id, '2026-11-10', '12:30');
    expect(received.status).toBe('received');
    r.script.held.set(id, received);
    await r.tick('2026-11-10', '13:00');
    expect(r.rows()[0]?.state).toBe('received');
    // Five days, urgent: three, counted from Tuesday 12:00, so Friday 13th at 12:00.
    await r.tick('2026-11-12', '12:30');
    await r.tick('2026-11-13', '11:30');
    expect(r.items()).toHaveLength(1);
    await r.tick('2026-11-13', '12:30');
    expect(r.items()).toHaveLength(2);
    expect(r.items()[1]).toMatchObject({ title: 'Referral not scheduled yet · call Camelback Root Care', priority: 'high' });
  });

  it('a declined referral raises a new item and a second send goes to another specialist', async () => {
    const r = await rig();
    const { item } = r.start();
    await r.send(item.id, 'spec_endo_01');
    const first = r.rows()[0]?.data.referral_id as string;
    expect(first).toBe('ref_0001');
    // The mock's fate for this one: declined once the specialist has looked at it.
    expect((await r.statusAt(first, '2026-11-11', '13:00')).status).toBe('declined');

    await r.tick('2026-11-10', '12:30');
    expect(r.rows()[0]?.state).toBe('received');
    expect(r.items()).toHaveLength(1);
    await r.tick('2026-11-11', '12:30');
    const row = r.rows()[0];
    expect(row).toMatchObject({ state: 'declined', reason: 'declined' });
    // The earlier id goes to the history, and the next send starts clean.
    expect(row?.data).toMatchObject({
      specialist: null,
      referral_id: null,
      history: [{ referral_id: 'ref_0001', specialist_id: 'spec_endo_01', practice: 'Desert Ridge Endodontics', outcome: 'declined' }],
    });
    const items = r.items();
    expect(items).toHaveLength(2);
    const next = items[1] as ConversationRow;
    expect(next).toMatchObject({ status: 'open', title: 'Referral declined · choose another specialist', patient_id: PPO, promise_kind: 'due', priority: 'normal' });
    expect(row?.conversation_id).toBe(next.id);
    expect(outcomes(r.deps.db, item.id).slice(-2)).toEqual(['received:received', 'declined:declined']);
    expect(r.counts()).toMatchObject({ failed: 1 });

    // It offers choose_specialist (without the one who declined) and, once someone is chosen, send.
    let v = await r.view(next.id);
    expect(v.actions.map((a) => a.name)).toEqual(['choose_specialist', 'cancel']);
    expect(v.actions[0]?.fields[0]?.options?.map((o) => o.value)).toEqual(['spec_endo_02', 'spec_endo_03']);
    expect(await r.act(next.id, 'send', { reason: REASON, documents: ['doc_x2'] })).toMatchObject({ ok: false, error: 'state' });
    expect(await r.act(next.id, 'choose_specialist', { specialist_id: 'spec_endo_01' })).toMatchObject({ ok: true, outcome: 'not_listed' });
    v = (await r.ok(next.id, 'choose_specialist', { specialist_id: 'spec_endo_03' })).view;
    // The reason the person wrote at the start is still the form's default, read from the first item's note.
    expect(v.actions.find((a) => a.name === 'send')?.fields.find((f) => f.name === 'reason')?.default).toBe(REASON);
    await r.ok(next.id, 'send', { reason: REASON, documents: ['doc_x2'] });
    expect(r.referrals().map((x) => [x.id, x.specialist_id]).sort()).toEqual([['ref_0001', 'spec_endo_01'], ['ref_0002', 'spec_endo_03']]);
    expect(r.rows()[0]).toMatchObject({ state: 'sent', data: { referral_id: 'ref_0002', specialist: { id: 'spec_endo_03' }, history: [{ referral_id: 'ref_0001' }] } });
    expect(getConversation(r.deps.db, next.id)?.status).toBe('resolved');
    expect(open(r)).toHaveLength(0);
    // It is followed again: the second one is received and then scheduled, with nothing raised.
    await r.tick('2026-11-11', '15:00');
    await r.tick('2026-11-12', '15:00');
    expect(r.rows()[0]?.state).toBe('scheduled');
    expect(r.items()).toHaveLength(2);
  });

  it('cancel stops following', async () => {
    const r = await rig({ pad: 1 });
    const { item } = r.start();
    await r.send(item.id, 'spec_endo_02');
    const id = r.rows()[0]?.data.referral_id as string;
    r.script.held.set(id, await r.statusAt(id, '2026-11-10', '10:30'));
    await r.tick('2026-11-11', '09:30');
    const call = r.items()[1] as ConversationRow;
    expect(call.status).toBe('open');

    const dry = await r.act(call.id, 'cancel', { why: 'treated_here' }, true);
    expect(dry).toMatchObject({ ok: true, dry_run: true });
    expect(r.rows()[0]?.state).toBe('sent');
    expect(await r.act(call.id, 'cancel', { why: 'because' })).toMatchObject({ ok: false, error: 'invalid' });
    const done = await r.ok(call.id, 'cancel', { why: 'treated_here' });
    expect(done.outcome).toBe('cancelled');
    expect(r.rows()[0]).toMatchObject({ state: 'cancelled', data: { cancel_why: 'treated_here' } });
    expect(getConversation(r.deps.db, call.id)?.status).toBe('resolved');
    expect(outcomes(r.deps.db, call.id)).toEqual(['raised', 'cancelled', 'cancel:cancelled']);
    expect(r.deps.db.prepare("SELECT detail FROM audit_log WHERE action = 'exception.action' ORDER BY id DESC LIMIT 1").pluck().get()).toBe('{"check":"referrals","action":"cancel","outcome":"cancelled"}');
    expect(referralsFor(r.deps.db, PPO)[0]).toMatchObject({ state: 'cancelled' });

    // The network moves on (the replay is dropped, so the mock answers as time passes), and none of it is followed.
    r.script.held.clear();
    const asked = r.script.calls.filter((c) => c.tool === 'get_referral_status').length;
    const events = JSON.stringify([outcomes(r.deps.db, call.id), outcomes(r.deps.db, item.id)]);
    await r.tick('2026-11-11', '13:00');
    await r.tick('2026-11-12', '13:00');
    await r.tick('2026-11-13', '13:00');
    expect(r.script.calls.filter((c) => c.tool === 'get_referral_status')).toHaveLength(asked);
    expect(r.rows()[0]?.state).toBe('cancelled');
    expect(JSON.stringify([outcomes(r.deps.db, call.id), outcomes(r.deps.db, item.id)])).toBe(events);
    expect(r.items()).toHaveLength(2);
    expect(open(r)).toHaveLength(0);
  });

  it('a draft can be cancelled; at most 60 referrals are asked about in a run, the longest-waiting first', async () => {
    const r = await rig();
    const draft = r.start();
    await r.ok(draft.item.id, 'cancel', { why: 'duplicate' });
    expect(r.rows()[0]).toMatchObject({ state: 'cancelled', data: { cancel_why: 'duplicate' } });
    expect(getConversation(r.deps.db, draft.item.id)?.status).toBe('resolved');

    // 61 referrals waiting on the network (rows set as a send would leave them).
    for (let i = 0; i < 61; i++) {
      const s = r.start({ patient: PPO });
      upsertCheck(r.deps.db, { check_key: 'referrals', ref: s.view.ref, patient_id: PPO, state: 'sent', data: { ...r.rows().find((x) => x.ref === s.view.ref)?.data, referral_id: `ref_w${String(i).padStart(3, '0')}`, sent_at: T0 } });
      r.script.held.set(`ref_w${String(i).padStart(3, '0')}`, { status: 'sent', appointment_date: null, updated_at: T0 });
    }
    await r.tick('2026-11-10', '10:30');
    const first = r.script.calls.filter((c) => c.tool === 'get_referral_status').map((c) => c.referral);
    expect(first).toHaveLength(60);
    expect(new Set(first).size).toBe(60);
    expect(r.counts()).toMatchObject({ checked: 60 });
    // The next run starts with the one that has not been asked about yet.
    r.script.calls.length = 0;
    await r.tick('2026-11-10', '11:00');
    const second = r.script.calls.filter((c) => c.tool === 'get_referral_status').map((c) => c.referral);
    expect(second).toHaveLength(60);
    expect(first.includes(second[0] as string)).toBe(false);
    expect(new Set([...first, ...second]).size).toBe(61);
  });
});

describe('the referral check as the engine sees it', () => {
  it('has its own identifiers, roles, jobs and settings', async () => {
    const check = EXCEPTION_CHECKS.find((c) => c.key === 'referrals');
    expect(check).toMatchObject({ key: 'referrals', ops_type: 'exc_referral', label: 'Referrals', roles: ['pms', 'referral_network'] });
    expect(check?.schedule({ team_key: 'front_office' })).toEqual([{ job: 'follow', kind: 'open_hours', every_minutes: 30 }]);
    expect(check?.lines.map((l) => l.id)).toEqual(['specialist', 'plan', 'documents', 'reason', 'sent', 'received', 'scheduled', 'completed']);
    expect(referralSettings.safeParse({ team_key: 'front_office' }).data).toEqual({ team_key: 'front_office', received_business_hours: 8, schedule_business_days: 5 });
    for (const bad of [{ received_business_hours: 0 }, { received_business_hours: 25 }, { received_business_hours: 1.5 }, { schedule_business_days: 0 }, { schedule_business_days: 16 }, { schedule_business_days: '5' }, { extra: 1 }]) {
      expect(referralSettings.safeParse({ team_key: 'front_office', ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    for (const ok of [{ received_business_hours: 1 }, { received_business_hours: 24 }, { schedule_business_days: 1 }, { schedule_business_days: 15 }]) {
      expect(referralSettings.safeParse({ team_key: 'front_office', ...ok }).success).toBe(true);
    }
  });

  it('urgent referrals wait half the schedule days, rounded up, at least one', () => {
    expect([scheduleDays('routine', 5), scheduleDays('routine', 15)]).toEqual([5, 15]);
    expect([1, 2, 3, 5, 7, 15].map((n) => scheduleDays('urgent', n))).toEqual([1, 1, 2, 3, 4, 8]);
  });
});

describe('the referrals seed', () => {
  it("is on in Atlantic, and its settings, like every other exception seed's, parse back unchanged through the engine's union and their own check", () => {
    expect(REFERRALS_SEED).toMatchObject({ key: 'referrals', name: 'Referrals', pattern: 'exception', kind: null, on_in_atlantic: true, banner: null });
    expect(REFERRALS_SEED.settings).toEqual({ team_key: 'front_office', received_business_hours: 8, schedule_business_days: 5 });
    // A created workflow's key ends `_<digits>` (FD-119): no seed may look like one.
    for (const s of WORKFLOW_SEEDS) expect(s.key, s.key).not.toMatch(/_\d+$/);
    expect(WORKFLOW_SEEDS).toContain(REFERRALS_SEED);
    expect(new Set(WORKFLOW_SEEDS.map((s) => s.key)).size).toBe(WORKFLOW_SEEDS.length);

    const union = settingsOf(EXCEPTION_CHECKS);
    const seeds = WORKFLOW_SEEDS.filter((s) => s.pattern === 'exception');
    expect(seeds.map((s) => s.key)).toContain('referrals');
    expect(seeds.length).toBeGreaterThanOrEqual(6);
    for (const s of seeds) {
      const own = EXCEPTION_CHECKS.find((c) => c.key === s.key)?.settings.safeParse(s.settings);
      expect(own?.success, s.key).toBe(true);
      expect(own?.data, s.key).toEqual(s.settings);
      // The union returns the first schema that accepts the input, with that schema's defaults added: a seed read back
      // changed was read as another check's.
      const through = union.safeParse(s.settings);
      expect(through.success, s.key).toBe(true);
      expect(through.data, s.key).toEqual(s.settings);
    }
  });

  it('seeds as written, on, and the engine accepts it', () => {
    restore = freezeClock(T0);
    made = makeDeps();
    createTeam(made.deps.db, { key: 'front_office', name: 'Front Office' });
    expect(seedWorkflows(made.deps.db, 'atlantic', [REFERRALS_SEED])).toMatchObject({ written: ['referrals'], skipped: [] });
    expect(getWorkflow(made.deps.db, 'referrals')).toMatchObject({ status: 'on', pattern: 'exception', settings: REFERRALS_SEED.settings });
  });
});
