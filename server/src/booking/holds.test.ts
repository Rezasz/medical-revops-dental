import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, testEnv, type TestApp } from '../../test/helpers.js';
import { runAction } from '../actions/run.js';
import { signSlot, slotKey } from '../actions/slots.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type Slot } from '../contracts.js';
import { updateConversation } from '../conversations/core.js';
import { conversationFor } from '../gate/gate.js';
import type { FreeInterval } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { findSlotsFor } from '../scheduling/service.js';
import { getPracticeProfile } from '../practice/profile.js';
import { readablePhone } from '../lib/phone.js';
import { getSchedulingRules, saveSchedulingRules } from '../scheduling/rules.js';
import { daySalt, markOf, practiceDay } from '../site/store.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { createHold, freeWithoutHolds, subtractHolds, sweepHolds, type HeldSlot, type HoldPerson } from './holds.js';

const TODAY = '2026-11-10'; // a Tuesday
const TOMORROW = '2026-11-11';
const phx = (date: string, time: string): number => zonedInstant(date, time, PRACTICE_TIME_ZONE).getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// Invented people on fictional numbers.
const ODESSA: HoldPerson = { first_name: 'Odessa', last_name: 'Quillfeather', date_of_birth: '1988-04-12', phone: '+16025550142', email: 'odessa.q@example.com' };
const BRAM: HoldPerson = { first_name: 'Bram', last_name: 'Ellicott', date_of_birth: '1979-09-30', phone: '+14805550143' };

let clockMs = phx(TODAY, '10:00');
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  t: TestApp;
  mocks: RunningMocks;
  /** what the stand-in SMS provider was asked to send */
  sent: { to: string; body: string }[];
}

function withSms(inner: ChannelRegistry, sent: Rig['sent']): ChannelRegistry {
  const sms: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ to, body: content.body });
      return { provider_message_id: `sms_${sent.length}` };
    },
  };
  return { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
}

/** The real app on a real database, Dentrix as FD-10's mock in-process, and a stand-in SMS provider behind the gate. */
async function rig(): Promise<Rig> {
  clockMs = phx(TODAY, '10:00');
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const t = await buildTestApp({ env });
  cleanups.push(() => t.cleanup());
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const sent: Rig['sent'] = [];
  t.deps.channels = withSms(t.deps.channels, sent);
  return { t, mocks, sent };
}

/** Tomorrow's first cleaning the finder offers. */
async function offered(r: Rig): Promise<Slot> {
  const found = await findSlotsFor(r.t.deps, { type: 'prophy', from: TOMORROW, to: TOMORROW });
  if (!found.ok || found.slots.length === 0) throw new Error('no cleaning offered tomorrow');
  return found.slots[0]!;
}
const held = (s: Slot): HeldSlot => ({ type: 'prophy', date: s.date, start: s.start, end: s.end, provider_id: s.provider_id });
const overlaps = (a: { date: string; start: string; end: string; provider_id: string }, b: typeof a): boolean =>
  a.date === b.date && a.provider_id === b.provider_id && a.start < b.end && b.start < a.end;

interface HoldDbRow {
  id: number;
  public_id: string;
  state: string;
  phone: string | null;
  first_name: string | null;
  last_name: string | null;
  date_of_birth: string | null;
  email: string | null;
  date: string;
  start: string;
  created_at: string;
  expires_at: string;
  closed_at: string | null;
}
const holdRows = (r: Rig): HoldDbRow[] => r.t.db.prepare('SELECT * FROM booking_holds ORDER BY id').all() as HoldDbRow[];

describe('subtracting holds', () => {
  const free = (provider_id: string, date: string, start: string, end: string, block_id = 'blk_1'): FreeInterval => ({
    provider_id,
    operatory_id: 'op_1',
    block_id,
    block_kind: 'hygiene',
    hold_until: null,
    date,
    start,
    end,
  });

  it("cuts each hold out of its own provider's free time on its own date, and nothing else", () => {
    const morning = free('prov_a', TOMORROW, '08:00', '12:00');
    expect(subtractHolds([morning], [])).toEqual([morning]);
    // A hold in the middle splits the interval; the pieces keep the block, room and hold.
    expect(subtractHolds([morning], [{ date: TOMORROW, start: '09:00', end: '10:00', provider_id: 'prov_a' }])).toEqual([
      { ...morning, end: '09:00' },
      { ...morning, start: '10:00' },
    ]);
    // At an edge, across an edge, and covering it whole.
    expect(subtractHolds([morning], [{ date: TOMORROW, start: '08:00', end: '09:00', provider_id: 'prov_a' }])).toEqual([{ ...morning, start: '09:00' }]);
    expect(subtractHolds([morning], [{ date: TOMORROW, start: '11:30', end: '12:30', provider_id: 'prov_a' }])).toEqual([{ ...morning, end: '11:30' }]);
    expect(subtractHolds([morning], [{ date: TOMORROW, start: '07:00', end: '13:00', provider_id: 'prov_a' }])).toEqual([]);
    // Touching is not overlapping.
    expect(subtractHolds([morning], [{ date: TOMORROW, start: '12:00', end: '13:00', provider_id: 'prov_a' }])).toEqual([morning]);
    // Another provider's hold, or another day's, leaves it alone; two holds cut twice.
    expect(subtractHolds([morning], [{ date: TOMORROW, start: '09:00', end: '10:00', provider_id: 'prov_b' }])).toEqual([morning]);
    expect(subtractHolds([morning], [{ date: TODAY, start: '09:00', end: '10:00', provider_id: 'prov_a' }])).toEqual([morning]);
    expect(
      subtractHolds(
        [morning, free('prov_b', TOMORROW, '08:00', '12:00', 'blk_2')],
        [
          { date: TOMORROW, start: '08:30', end: '09:00', provider_id: 'prov_a' },
          { date: TOMORROW, start: '10:00', end: '11:00', provider_id: 'prov_a' },
        ],
      ),
    ).toEqual([
      { ...morning, end: '08:30' },
      { ...morning, start: '09:00', end: '10:00' },
      { ...morning, start: '11:00' },
      free('prov_b', TOMORROW, '08:00', '12:00', 'blk_2'),
    ]);
  });
});

describe('holds', () => {
  it('two holds on one slot at once: one wins, one gets slot_taken', async () => {
    const r = await rig();
    const slot = held(await offered(r));
    // Dentrix answers both reads together, so both checks pass before either writes: only the transaction's own
    // re-check of the overlap can keep the time for one.
    const real = r.t.deps.connectors;
    const waiting: (() => void)[] = [];
    r.t.deps.connectors = {
      ...real,
      forRole: ((role: Parameters<typeof real.forRole>[0]) => {
        const client = real.forRole(role);
        if (!client || role !== 'pms') return client;
        return {
          ...client,
          call: (async (tool: string, args: unknown, signal?: AbortSignal) => {
            const answer = await (client.call as (t: string, a: unknown, s?: AbortSignal) => Promise<unknown>)(tool, args, signal);
            if (tool !== 'get_availability') return answer;
            await new Promise<void>((go) => {
              waiting.push(go);
              if (waiting.length === 2) for (const w of waiting) w();
            });
            return answer;
          }) as typeof client.call,
        };
      }) as typeof real.forRole,
    };
    const [a, b] = await Promise.all([
      createHold(r.t.deps, { slot, person: ODESSA, source: 'site', ip: '203.0.113.7', lang: 'en' }),
      createHold(r.t.deps, { slot, person: BRAM, source: 'site', ip: '203.0.113.8', lang: 'en' }),
    ]);
    expect([a, b].map((x) => (x.ok ? 'held' : x.code)).sort()).toEqual(['held', 'slot_taken']);
    const winner = a.ok ? ODESSA : BRAM;
    expect(holdRows(r).map((h) => [h.state, h.phone])).toEqual([['pending', winner.phone]]);
    expect(r.sent.map((m) => m.to)).toEqual([winner.phone]);
    r.t.deps.connectors = real;

    // A time that overlaps it, a quarter of an hour later, is taken as well.
    const plus15 = (t: string): string => {
      const m = Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) + 15;
      return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    };
    const third = await createHold(r.t.deps, { slot: { ...slot, start: plus15(slot.start), end: plus15(slot.end) }, person: { ...BRAM, phone: '+16235550144' }, source: 'site', ip: '203.0.113.9', lang: 'en' });
    expect(third.ok ? 'held' : third.code).toBe('slot_taken');
    expect(holdRows(r)).toHaveLength(1);
  });

  it("a held time leaves findSlotsFor and FD-29's re-validation", async () => {
    const r = await rig();
    const offer = await offered(r);
    const slot = held(offer);
    // A verified patient's SMS thread, with the same time signed for it, as find_slots would have offered it.
    const patientId = (r.mocks.store.list<{ id: string }>('patient')[0] as { id: string }).id;
    const thread = conversationFor(r.t.deps, { channel: 'sms', address: '+14805550150', patient_id: patientId }, { kind: 'system' }).conversation;
    updateConversation(r.t.db, thread.id, { identity: 'verified' }, { kind: 'assistant' });
    const slotId = signSlot(slotKey(parseSettingsKey(r.t.deps.env.SETTINGS_KEY)), {
      v: 1,
      conversation_id: thread.id,
      type: 'prophy',
      date: offer.date,
      start: offer.start,
      end: offer.end,
      provider_id: offer.provider_id,
      operatory_id: offer.operatory_id,
      block_id: offer.block_id,
      expires_ms: realNowMs() + 30 * MINUTE,
    });
    const bookDry = () => runAction(r.t.deps, thread.id, 'book_slot', { slot_id: slotId }, { actor: { kind: 'assistant' }, dryRun: true });
    // Free before the hold: the re-validation says yes.
    const before = await bookDry();
    expect(before.ok ? 'ok' : before.error).toBe('ok');

    const made = await createHold(r.t.deps, { slot, person: ODESSA, source: 'site', ip: '203.0.113.7', lang: 'en' });
    expect(made.ok ? 'held' : made.code).toBe('held');
    if (!made.ok) return;

    const after = await findSlotsFor(r.t.deps, { type: 'prophy', from: TOMORROW, to: TOMORROW });
    expect(after.ok).toBe(true);
    if (after.ok) expect(after.slots.filter((s) => overlaps(s, slot))).toEqual([]);
    const refused = await bookDry();
    expect(refused.ok ? 'ok' : refused.error).toBe('conflict');

    // The seam itself: no free interval covers the held time, except for the hold's own booking.
    const args = { from: slot.date, to: slot.date, provider_id: slot.provider_id, min_minutes: 60 };
    const covers = (f: FreeInterval) => f.date === slot.date && f.provider_id === slot.provider_id && f.start <= slot.start && f.end >= slot.end;
    const without = await freeWithoutHolds(r.t.deps, args);
    expect(without.ok && without.value.free.filter(covers)).toEqual([]);
    const own = await freeWithoutHolds(r.t.deps, { ...args, except_hold: made.hold.id });
    expect(own.ok && own.value.free.filter(covers).length).toBe(1);

    // Every booker's availability read goes through the seam: none of them asks Dentrix for free time itself.
    for (const file of ['../scheduling/service.ts', '../actions/pms.ts', '../waitlist/offers.ts', '../waitlist/fill.ts']) {
      const text = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(text.includes("'get_availability'"), file).toBe(false);
      expect(text.includes('freeWithoutHolds('), file).toBe(true);
    }
  });

  it('a pending hold expires at 10 minutes, frees the slot and sends nothing more', async () => {
    const r = await rig();
    const slot = held(await offered(r));
    const start = clockMs;
    const made = await createHold(r.t.deps, { slot, person: ODESSA, source: 'site', ip: '203.0.113.7', lang: 'en' });
    expect(made.ok ? 'held' : made.code).toBe('held');
    if (!made.ok) return;
    expect(made.hold.expires_at).toBe(new Date(start + 10 * MINUTE).toISOString());
    expect(r.sent).toHaveLength(1);
    const heldNow = async () => {
      const found = await findSlotsFor(r.t.deps, { type: 'prophy', from: TOMORROW, to: TOMORROW });
      return found.ok && found.slots.every((s) => !overlaps(s, slot));
    };

    // A millisecond before: still held.
    clockMs = start + 10 * MINUTE - 1;
    expect(sweepHolds(r.t.deps, new Date(clockMs))).toEqual({ expired: 0, scrubbed: 0 });
    expect(holdRows(r)[0]?.state).toBe('pending');
    expect(await heldNow()).toBe(true);

    // At 10 minutes the time is free again, and the sweep closes the hold.
    clockMs = start + 10 * MINUTE;
    expect(await heldNow()).toBe(false);
    expect(sweepHolds(r.t.deps, new Date(clockMs))).toEqual({ expired: 1, scrubbed: 0 });
    expect(holdRows(r)[0]).toMatchObject({ state: 'expired', closed_at: new Date(clockMs).toISOString() });
    for (let i = 0; i < 5; i += 1) {
      clockMs += MINUTE;
      expect(sweepHolds(r.t.deps, new Date(clockMs))).toEqual({ expired: 0, scrubbed: 0 });
    }
    // Nothing more is ever sent for it.
    expect(r.sent).toHaveLength(1);
    expect(r.t.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(1);
  });

  it('personal fields are nulled 24 hours after close', async () => {
    const r = await rig();
    const slot = held(await offered(r));
    const made = await createHold(r.t.deps, { slot, person: ODESSA, source: 'site', ip: '203.0.113.7', lang: 'en' });
    expect(made.ok ? 'held' : made.code).toBe('held');
    if (!made.ok) return;
    clockMs += 10 * MINUTE;
    expect(sweepHolds(r.t.deps, new Date(clockMs)).expired).toBe(1);
    const closedAt = clockMs;
    expect(holdRows(r)[0]).toMatchObject({ first_name: 'Odessa', last_name: 'Quillfeather', date_of_birth: '1988-04-12', phone: ODESSA.phone, email: ODESSA.email });

    // A second hold, open: never scrubbed while it is open.
    const other = await offered(r);
    const open = await createHold(r.t.deps, { slot: held(other), person: BRAM, source: 'site', ip: '203.0.113.8', lang: 'en' });
    expect(open.ok ? 'held' : open.code).toBe('held');
    if (!open.ok) return;
    r.t.db.prepare("UPDATE booking_holds SET expires_at = ? WHERE id = ?").run(new Date(closedAt + 48 * HOUR).toISOString(), open.hold.id);

    clockMs = closedAt + 24 * HOUR - 1;
    expect(sweepHolds(r.t.deps, new Date(clockMs))).toEqual({ expired: 0, scrubbed: 0 });
    expect(holdRows(r)[0]?.phone).toBe(ODESSA.phone);
    clockMs = closedAt + 24 * HOUR;
    expect(sweepHolds(r.t.deps, new Date(clockMs))).toEqual({ expired: 0, scrubbed: 1 });
    const [scrubbed, kept] = holdRows(r);
    expect(scrubbed).toMatchObject({ first_name: null, last_name: null, date_of_birth: null, phone: null, email: null, state: 'expired', date: slot.date, start: slot.start });
    expect(kept).toMatchObject({ first_name: 'Bram', phone: BRAM.phone, state: 'pending' });
    // Once is enough.
    clockMs += HOUR;
    expect(sweepHolds(r.t.deps, new Date(clockMs)).scrubbed).toBe(0);
  });
});

// ───────────── through the hold page's API ─────────────

const SITE = 'site.prima.example.test';
const IP = '203.0.113.40';

/** Cleanings switched on for the page, as the practice would in Settings. */
function selfBookCleanings(r: Rig): void {
  const rules = getSchedulingRules(r.t.db);
  saveSchedulingRules(r.t.db, { ...rules, types: rules.types.map((t) => (t.type === 'prophy' ? { ...t, self_bookable: true } : t)) });
}

/** The page's slot tokens for tomorrow's cleanings, then the 3 seconds a person takes to read them. */
async function pageSlots(r: Rig, wait = 3_000): Promise<string[]> {
  const res = await r.t.app.inject({ method: 'POST', url: '/api/public/booking/slots', headers: { host: SITE }, remoteAddress: IP, payload: { type: 'prophy', from: TOMORROW } });
  expect(res.statusCode).toBe(200);
  clockMs += wait;
  return (res.json() as { slots: { slot_token: string }[] }).slots.map((s) => s.slot_token);
}

const asked = (p: HoldPerson, token: string, more: Record<string, unknown> = {}) => ({
  slot_token: token,
  first_name: p.first_name,
  last_name: p.last_name,
  date_of_birth: p.date_of_birth,
  phone: p.phone,
  ...(p.email !== undefined ? { email: p.email } : {}),
  consent: true,
  ...more,
});
const postHold = (r: Rig, body: unknown, ip = IP) =>
  r.t.app.inject({ method: 'POST', url: '/api/public/booking/holds', headers: { host: SITE }, remoteAddress: ip, payload: body as Record<string, unknown> });

describe('holds through the page', () => {
  it('a hold texts the number once and answers the same for a known, unknown or opted-out number', async () => {
    const r = await rig();
    selfBookCleanings(r);
    const all = r.mocks.store.list<Patient>('patient');
    const known = all.find((x) => x.status === 'active' && x.phone !== null) as Patient;
    const KNOWN: HoldPerson = { first_name: known.first_name, last_name: known.last_name, date_of_birth: known.date_of_birth, phone: known.phone as string };
    const UNKNOWN: HoldPerson = { first_name: 'Linnea', last_name: 'Strand', date_of_birth: '1996-08-21', phone: '+15205550145' };
    const OPTED: HoldPerson = { first_name: 'Ottoline', last_name: 'Brack', date_of_birth: '1969-02-02', phone: '+16235550146' };
    r.t.db.prepare('INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES (?, ?, ?)').run('sms', OPTED.phone, new Date(clockMs - HOUR).toISOString());

    const tokens = await pageSlots(r);
    const answers = [];
    for (const [i, p] of [KNOWN, UNKNOWN, OPTED].entries()) {
      const res = await postHold(r, asked(p, tokens[i]!), `203.0.113.${50 + i}`);
      answers.push({ status: res.statusCode, cache: res.headers['cache-control'], body: res.json() as Record<string, string> });
    }
    const shape = answers.map((a) => ({
      status: a.status,
      cache: a.cache,
      keys: Object.keys(a.body).sort(),
      hold: /^bh_[A-Za-z0-9_-]{22}$/.test(a.body.hold ?? ''),
      expires_at: a.body.expires_at,
      masked: (a.body.masked_phone ?? '').slice(0, -4),
    }));
    expect(shape[0]).toEqual({ status: 200, cache: 'no-store', keys: ['expires_at', 'hold', 'masked_phone'], hold: true, expires_at: new Date(clockMs + 10 * MINUTE).toISOString(), masked: '(•••) •••-' });
    expect(shape).toEqual([shape[0], shape[0], shape[0]]);
    expect(answers.map((a) => a.body.masked_phone)).toEqual([`(•••) •••-${KNOWN.phone.slice(-4)}`, '(•••) •••-0145', '(•••) •••-0146']);
    // One text each to the two that may get one; nothing to the opted-out number.
    expect(r.sent.map((m) => m.to)).toEqual([KNOWN.phone, UNKNOWN.phone]);
    expect(holdRows(r).map((h) => h.state)).toEqual(['pending', 'pending', 'pending']);
  });

  it('each limit answers 429', async () => {
    const r = await rig();
    selfBookCleanings(r);
    const busy = { error: 'busy', message: `Too many requests — please call ${readablePhone(getPracticeProfile(r.t.db).phone)}.` };
    const markOfIp = (ip: string) => markOf(daySalt(r.t.db, practiceDay(new Date(clockMs))), `hold\n${ip}`);
    const dayStart = zonedInstant(TODAY, '00:00', PRACTICE_TIME_ZONE).getTime();
    let n = 0;
    /** Holds already on file, on a far date so none overlaps the time asked for. */
    function seed(count: number, o: { phone?: string; ip?: string; open: boolean; at: number }): void {
      const insert = r.t.db.prepare(
        `INSERT INTO booking_holds (public_id, state, source, type, date, start, end, provider_id, phone, ip_mark, created_at, expires_at, closed_at)
         VALUES (?, ?, 'site', 'prophy', '2027-03-01', '08:00', '09:00', 'prov_far', ?, ?, ?, ?, ?)`,
      );
      for (let i = 0; i < count; i += 1) {
        n += 1;
        const created = new Date(o.at).toISOString();
        insert.run(`bh_seed${String(n).padStart(19, '0')}`, o.open ? 'pending' : 'expired', o.phone ?? `+1602555${String(1000 + (n % 9000)).padStart(4, '0')}`, o.ip !== undefined ? markOfIp(o.ip) : null, created, o.open ? new Date(clockMs + 5 * MINUTE).toISOString() : created, o.open ? null : created);
      }
    }
    const cases: { name: string; seed: (k: number) => void; limit: number; phone: string; ip: string }[] = [
      { name: 'per number open', limit: 1, phone: '+16025550147', ip: '203.0.113.60', seed: (k) => seed(k, { phone: '+16025550147', open: true, at: clockMs - MINUTE }) },
      { name: 'per number a day', limit: 3, phone: '+16025550148', ip: '203.0.113.61', seed: (k) => seed(k, { phone: '+16025550148', open: false, at: dayStart + HOUR }) },
      { name: 'per IP open', limit: 2, phone: '+16025550149', ip: '203.0.113.62', seed: (k) => seed(k, { ip: '203.0.113.62', open: true, at: clockMs - MINUTE }) },
      { name: 'per IP an hour', limit: 5, phone: '+16025550150', ip: '203.0.113.63', seed: (k) => seed(k, { ip: '203.0.113.63', open: false, at: clockMs - 30 * MINUTE }) },
      { name: 'per IP a day', limit: 20, phone: '+16025550151', ip: '203.0.113.64', seed: (k) => seed(k, { ip: '203.0.113.64', open: false, at: dayStart + HOUR }) },
      { name: 'practice open', limit: 20, phone: '+16025550152', ip: '203.0.113.65', seed: (k) => seed(k, { open: true, at: clockMs - MINUTE }) },
      { name: 'practice a day', limit: 200, phone: '+16025550153', ip: '203.0.113.66', seed: (k) => seed(k, { open: false, at: dayStart + HOUR }) },
    ];
    const results: Record<string, unknown> = {};
    for (const c of cases) {
      const person: HoldPerson = { first_name: 'Ysolde', last_name: 'Carrow', date_of_birth: '1990-10-10', phone: c.phone };
      // One under the limit: held.
      c.seed(c.limit - 1);
      const [token] = await pageSlots(r);
      const under = await postHold(r, asked(person, token!), c.ip);
      r.t.db.prepare('DELETE FROM booking_holds').run();
      // At the limit: busy, and nothing held.
      c.seed(c.limit);
      const [again] = await pageSlots(r);
      const at = await postHold(r, asked(person, again!), c.ip);
      const held = r.t.db.prepare("SELECT COUNT(*) FROM booking_holds WHERE provider_id != 'prov_far'").pluck().get();
      r.t.db.prepare('DELETE FROM booking_holds').run();
      results[c.name] = { under: under.statusCode, at: at.statusCode, body: at.json(), cache: at.headers['cache-control'], held };
    }
    expect(results).toEqual(Object.fromEntries(cases.map((c) => [c.name, { under: 200, at: 429, body: busy, cache: 'no-store', held: 0 }])));
  });

  it('a token younger than 3 s or a filled honeypot is refused', async () => {
    const r = await rig();
    selfBookCleanings(r);
    const [young] = await pageSlots(r, 2_999);
    const tooSoon = await postHold(r, asked(ODESSA, young!));
    expect([tooSoon.statusCode, tooSoon.json()]).toEqual([410, { error: 'slot_expired' }]);
    clockMs += 1;
    const honey = await postHold(r, asked(ODESSA, young!, { website: 'http://spam.example.com' }));
    expect([honey.statusCode, honey.json()]).toEqual([400, { error: 'bad_request' }]);
    expect(holdRows(r)).toEqual([]);
    expect(r.sent).toEqual([]);
    // The same token, 3 s old, and the honeypot empty: held.
    const ok = await postHold(r, asked(ODESSA, young!, { website: '' }));
    expect(ok.statusCode).toBe(200);
    expect(holdRows(r)).toHaveLength(1);
  });
});

// The existing case's "known" number is known to Dentrix only, with an empty mirror and inbox, so nothing on the hold
// path can tell it from a stranger's; this one's number already has an inbox SMS thread linked to the patient.

describe('holds through the page, for a number the inbox already links to a patient', () => {
  it('a hold answers the same for a number whose SMS thread is linked to a patient as for an unknown one', async () => {
    const r = await rig();
    selfBookCleanings(r);
    const all = r.mocks.store.list<Patient>('patient');
    const known = all.find((x) => x.status === 'active' && x.phone !== null && all.filter((y) => y.phone === x.phone).length === 1) as Patient;
    const LINKED: HoldPerson = { first_name: known.first_name, last_name: known.last_name, date_of_birth: known.date_of_birth, phone: known.phone as string };
    const STRANGER: HoldPerson = { first_name: 'Linnea', last_name: 'Strand', date_of_birth: '1996-08-21', phone: '+15205550145' };
    // The number's SMS thread is already in the inbox, linked to the patient and verified.
    const thread = conversationFor(r.t.deps, { channel: 'sms', address: LINKED.phone, patient_id: known.id }, { kind: 'system' }).conversation;
    updateConversation(r.t.db, thread.id, { identity: 'verified' }, { kind: 'assistant' });

    const answers = [];
    for (const [i, p] of [LINKED, STRANGER].entries()) {
      const [token] = await pageSlots(r);
      const res = await postHold(r, asked(p, token!), `203.0.113.${80 + i}`);
      const body = res.json() as Record<string, string>;
      answers.push({
        status: res.statusCode,
        cache: res.headers['cache-control'],
        keys: Object.keys(body).sort(),
        hold: /^bh_[A-Za-z0-9_-]{22}$/.test(body.hold ?? ''),
        expires_in: Date.parse(body.expires_at ?? '') - clockMs,
        masked: (body.masked_phone ?? '').slice(0, -4),
      });
    }
    expect(answers[0]).toEqual({ status: 200, cache: 'no-store', keys: ['expires_at', 'hold', 'masked_phone'], hold: true, expires_in: 10 * MINUTE, masked: '(•••) •••-' });
    expect(answers).toEqual([answers[0], answers[0]]);
    // The linked thread is the one the hold used: the case exercises the linked path, not a new thread.
    expect(r.t.db.prepare('SELECT conversation_id FROM booking_holds ORDER BY id').pluck().all()[0]).toBe(thread.id);
    expect(r.sent.map((m) => m.to)).toEqual([LINKED.phone, STRANGER.phone]);
    expect(holdRows(r).map((h) => h.state)).toEqual(['pending', 'pending']);
  });
});
