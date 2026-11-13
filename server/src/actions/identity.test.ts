import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, seedAgent, testEnv, type TestDeps } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { Channel, ConversationRow, CrmPatientRow } from '../contracts.js';
import { getConversation, listEvents, openPatientConversation, recordInbound, updateConversation } from '../conversations/core.js';
import { runFullSync } from '../crm/sync.js';
import type { Db } from '../db/core.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { channelClass, endCallVerification, identify, recordsConfirmed, verifyIdentity } from './identity.js';
import { runAction } from './run.js';

const TUESDAY_10 = Date.parse('2026-11-10T10:00:00-07:00');
const MINUTE = 60_000;
let clockMs = TUESDAY_10;

let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  mocks: RunningMocks;
  deps: TestDeps;
  db: Db;
  file: string;
}

/**
 * The app's deps over a real database file, the pms connector at the in-process mock Dentrix, the mirror synced.
 * `patients` adds records to Dentrix before the sync, each made from one of its own.
 */
async function rig(opts: { patients?: (like: Patient) => Patient[] } = {}): Promise<Rig> {
  clockMs = TUESDAY_10;
  setClockForTests(() => clockMs);
  const mocks = await startMocks({ modules: [dentrixModule] });
  cleanups.push(() => mocks.close());
  if (opts.patients) {
    const like = mocks.store.list<Patient>('patient')[0];
    if (!like) throw new Error('the dataset has no patient');
    for (const p of opts.patients(like)) mocks.store.put('patient', p.id, p);
  }
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const { deps, tmp } = makeDeps({ env });
  cleanups.push(async () => {
    await deps.connectors.close();
    tmp.cleanup();
  });
  seedConnectorsFromEnv(tmp.db, env, parseSettingsKey(env.SETTINGS_KEY));
  const synced = await runFullSync(deps);
  expect(synced.ok).toBe(true);
  return { mocks, deps, db: tmp.db, file: tmp.file };
}

const patientsByPhone = (db: Db, size: 'one' | 'many'): CrmPatientRow[][] => {
  const phones = db
    .prepare(`SELECT phone FROM crm_patients WHERE phone IS NOT NULL GROUP BY phone HAVING COUNT(*) ${size === 'one' ? '= 1' : '>= 2'} ORDER BY phone`)
    .pluck()
    .all() as string[];
  return phones.map((p) => db.prepare('SELECT * FROM crm_patients WHERE phone = ? ORDER BY id').all(p) as CrmPatientRow[]);
};

/** A household whose members all have different first names and dates of birth. */
function household(db: Db, skip = 0): CrmPatientRow[] {
  const all = patientsByPhone(db, 'many').filter(
    (h) => new Set(h.map((p) => p.first_name.toLowerCase())).size === h.length && new Set(h.map((p) => p.date_of_birth)).size === h.length,
  );
  const found = all[skip];
  if (!found) throw new Error('the dataset has no such household');
  return found;
}

function single(db: Db, skip = 0): CrmPatientRow {
  const found = patientsByPhone(db, 'one')[skip]?.[0];
  if (!found) throw new Error('the dataset has no patient with a number of their own');
  return found;
}

const inbound = (db: Db, channel: Channel, address: string): number => recordInbound(db, { channel, address, body: 'Hi there' }).conversation.id;
const row = (db: Db, id: number): ConversationRow => getConversation(db, id)!;
const checks = (db: Db, id: number) => listEvents(db, id).filter((e) => e.type === 'identity_check');
/** Another first name, and a date of birth a day later: a wrong answer either way. */
const otherDay = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

interface RaceOutcome {
  results: string[];
  errors: string[];
}

type RaceWork = { conversationId: number; claim: { first_name: string; date_of_birth: string } }[];

/**
 * Two workers, each on its own connection to the same file, start at once and verify their conversations in turn: both
 * the same list, or the second its own.
 */
async function raceVerify(file: string, work: RaceWork, secondWork: RaceWork = work): Promise<RaceOutcome[]> {
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const workers = [work, secondWork].map(
    (mine) => new Worker(new URL('./identity.race.worker.mjs', import.meta.url), { workerData: { file, work: mine, start: gate.buffer, clockMs } }),
  );
  const outcomes = workers.map(
    (w) =>
      new Promise<RaceOutcome>((resolve, reject) => {
        w.on('error', reject);
        w.on('message', (m: unknown) => {
          if (m !== 'ready') resolve(m as RaceOutcome);
        });
      }),
  );
  await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  return Promise.all(outcomes);
}

describe('identity tiers', () => {
  it('a text from a number on file for one patient verifies and links that patient', async () => {
    const r = await rig();
    const p = single(r.db);
    expect(channelClass('sms')).toBe('phone');
    expect(channelClass('whatsapp')).toBe('phone');
    expect(channelClass('voice')).toBe('phone');

    // Not on a call: caller ID never verifies there (§11.1, below).
    for (const channel of ['sms', 'whatsapp'] as const) {
      const id = inbound(r.db, channel, p.phone!);
      expect(row(r.db, id)).toMatchObject({ patient_id: null, identity: 'unknown' });
      const after = identify(r.deps, id);
      expect(after).toMatchObject({ patient_id: p.id, identity: 'verified' });
      expect(row(r.db, id)).toMatchObject({ patient_id: p.id, identity: 'verified' });
      // Through FD-14's updateConversation, as the assistant.
      const identified = listEvents(r.db, id).filter((e) => e.type === 'identified');
      expect(identified.map((e) => [e.actor_kind, e.detail])).toEqual([['assistant', { patient_id: p.id, identity: 'verified' }]]);
      // A second turn changes nothing.
      identify(r.deps, id);
      expect(listEvents(r.db, id).filter((e) => e.type === 'identified')).toHaveLength(1);
    }

    // A number on file for nobody: unknown, nothing linked.
    const stranger = inbound(r.db, 'sms', '+16025550181');
    expect(r.db.prepare("SELECT COUNT(*) FROM crm_patients WHERE phone = '+16025550181'").pluck().get()).toBe(0);
    expect(identify(r.deps, stranger)).toMatchObject({ patient_id: null, identity: 'unknown' });
  });

  it('a number two patients hold in two spellings is not verified on its own', async () => {
    // Two invented people, no household, on one invented UK number: Dentrix holds it with the trunk 0 on one record and
    // without on the other. Both come through the connector and the full sync.
    const plain = '+442071234567';
    const r = await rig({
      patients: (like) => [
        { ...like, id: 'pat_t901', first_name: 'Hesper', last_name: 'Quayle', date_of_birth: '1981-03-04', phone: '+4402071234567', household_id: null },
        { ...like, id: 'pat_t902', first_name: 'Orrin', last_name: 'Vantongeren', date_of_birth: '1979-05-06', phone: plain, household_id: null },
      ],
    });
    expect(r.db.prepare("SELECT id FROM crm_patients WHERE id IN ('pat_t901', 'pat_t902') ORDER BY id").pluck().all()).toEqual(['pat_t901', 'pat_t902']);

    for (const channel of ['sms', 'whatsapp', 'voice'] as const) {
      const id = inbound(r.db, channel, plain);
      // Either of them could be holding the phone: the number alone links nobody.
      expect(identify(r.deps, id), channel).toMatchObject({ patient_id: null, identity: 'unverified' });
      expect(row(r.db, id), channel).toMatchObject({ patient_id: null, identity: 'unverified' });
      // The first name and date of birth of the one writing pick them, as on any shared number.
      // On a call the last name too (§11.1).
      const claim = { first_name: 'Hesper', ...(channel === 'voice' ? { last_name: 'Quayle' } : {}), date_of_birth: '1981-03-04' };
      expect(verifyIdentity(r.deps, id, claim), channel).toEqual({ ok: true, patient_id: 'pat_t901' });
    }
  });

  it('a household number stays unverified until first name and date of birth pick one', async () => {
    const r = await rig();
    const [a, b] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const id = inbound(r.db, 'sms', a.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: null, identity: 'unverified' });

    // One member's first name with another's date of birth picks nobody.
    expect(verifyIdentity(r.deps, id, { first_name: a.first_name, date_of_birth: b.date_of_birth })).toEqual({ ok: false, error: 'no_match' });
    expect(row(r.db, id)).toMatchObject({ patient_id: null, identity: 'unverified' });
    expect(identify(r.deps, id)).toMatchObject({ patient_id: null, identity: 'unverified' });

    // Names compare whole, ignoring case and accents and the spaces around them.
    const shouted = ` ${a.first_name.toUpperCase()} `;
    expect(verifyIdentity(r.deps, id, { first_name: shouted, date_of_birth: a.date_of_birth })).toEqual({ ok: true, patient_id: a.id });
    expect(row(r.db, id)).toMatchObject({ patient_id: a.id, identity: 'verified' });
    // The next turn's identify keeps the member the household picked.
    expect(identify(r.deps, id)).toMatchObject({ patient_id: a.id, identity: 'verified' });

    // A prefix of the name is not the name.
    const other = inbound(r.db, 'whatsapp', a.phone!);
    identify(r.deps, other);
    expect(verifyIdentity(r.deps, other, { first_name: b.first_name.slice(0, 2), date_of_birth: b.date_of_birth })).toEqual({ ok: false, error: 'no_match' });

    // Each check is one identity_check event of field names: never a name or a date of birth.
    const events = checks(r.db, id);
    expect(events.map((e) => e.detail)).toEqual([
      { result: 'no_match', fields: 'first_name,date_of_birth' },
      { result: 'match', fields: 'first_name,date_of_birth' },
    ]);
    const stored = JSON.stringify(listEvents(r.db, id));
    for (const value of [a.first_name, b.first_name, a.date_of_birth, b.date_of_birth, a.phone!]) expect(stored).not.toContain(value);
  });

  it("a household pick ends 30 minutes after the patient's last message, or at the end of the practice day", async () => {
    const r = await rig();
    const [a] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const say = (channel: Channel) => recordInbound(r.db, { channel, address: a.phone!, body: 'One more thing' });
    const at = (minutes: number) => {
      clockMs = TUESDAY_10 + minutes * MINUTE;
    };

    // Picked at 10:00.
    const id = inbound(r.db, 'sms', a.phone!);
    identify(r.deps, id);
    expect(verifyIdentity(r.deps, id, { first_name: a.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: true, patient_id: a.id });
    // Messages at 10:20 and 10:45: 45 minutes since the pick, but no silence over 30.
    for (const minutes of [20, 45]) {
      at(minutes);
      say('sms');
      expect(identify(r.deps, id), `10:${minutes}`).toMatchObject({ patient_id: a.id, identity: 'verified' });
    }
    // A message at 11:30, 45 minutes after the last: a new call. The pick is over, and the overview with it.
    at(90);
    say('sms');
    expect(identify(r.deps, id)).toMatchObject({ patient_id: null, identity: 'unverified' });
    expect(listEvents(r.db, id).filter((e) => e.type === 'identified').at(-1)).toMatchObject({ actor_kind: 'assistant', detail: { patient_id: null, identity: 'unverified' } });
    const overview = await runAction(r.deps, id, 'get_patient_overview', {}, { actor: { kind: 'assistant' }, dryRun: false });
    expect(overview.ok ? 'ok' : overview.error).toBe('needs_dob');

    // Picked at 23:50, a message at 00:05: 15 minutes, but the practice day has ended.
    const late = inbound(r.db, 'whatsapp', a.phone!);
    identify(r.deps, late);
    at(13 * 60 + 50);
    expect(verifyIdentity(r.deps, late, { first_name: a.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: true, patient_id: a.id });
    at(14 * 60 + 5);
    say('whatsapp');
    expect(identify(r.deps, late)).toMatchObject({ patient_id: null, identity: 'unverified' });
  });

  it("on a household number each member's own first name and date of birth links that member, and a non-member's links nobody", async () => {
    const r = await rig();
    const [a, b] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const outsider = single(r.db);
    expect(outsider.phone).not.toBe(a.phone);
    const id = inbound(r.db, 'sms', a.phone!);
    identify(r.deps, id);

    // Nobody linked yet: a patient on another number is nobody here.
    expect(verifyIdentity(r.deps, id, { first_name: outsider.first_name, date_of_birth: outsider.date_of_birth })).toEqual({ ok: false, error: 'no_match' });
    expect(row(r.db, id)).toMatchObject({ patient_id: null, identity: 'unverified' });
    // A answers, then B on the same shared phone: each links the member who answered.
    expect(verifyIdentity(r.deps, id, { first_name: a.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: true, patient_id: a.id });
    expect(verifyIdentity(r.deps, id, { first_name: b.first_name, date_of_birth: b.date_of_birth })).toEqual({ ok: true, patient_id: b.id });
    expect(row(r.db, id)).toMatchObject({ patient_id: b.id, identity: 'verified' });
    // On the linked thread too, a non-member's details link nobody.
    expect(verifyIdentity(r.deps, id, { first_name: outsider.first_name, date_of_birth: outsider.date_of_birth })).toEqual({ ok: false, error: 'no_match' });
    expect(row(r.db, id)).toMatchObject({ patient_id: b.id, identity: 'verified' });
    expect(checks(r.db, id).map((e) => e.detail.result)).toEqual(['no_match', 'match', 'match', 'no_match']);
  });

  it('email, web chat, social and forms are never verified, even when the address is on file', async () => {
    const r = await rig();
    const withEmail = r.db.prepare('SELECT * FROM crm_patients WHERE email IS NOT NULL ORDER BY id LIMIT 1').get() as CrmPatientRow;
    const p = single(r.db);
    const cases: [Channel, string][] = [
      ['email', withEmail.email!.toLowerCase()],
      ['webchat', 'webchat-visitor-0001'],
      ['social', 'social-user-0001'],
      ['form', 'form-entry-0001'],
    ];
    for (const [channel, address] of cases) {
      expect(channelClass(channel)).toBe('other');
      const id = inbound(r.db, channel, address);
      expect(identify(r.deps, id), channel).toMatchObject({ patient_id: null, identity: 'unverified' });
      // No date of birth verifies an address there.
      expect(verifyIdentity(r.deps, id, { first_name: withEmail.first_name, last_name: withEmail.last_name, date_of_birth: withEmail.date_of_birth })).toEqual({
        ok: false,
        error: 'not_allowed',
      });
      expect(row(r.db, id)).toMatchObject({ patient_id: null, identity: 'unverified' });
      expect(checks(r.db, id)).toEqual([]);
    }
    // Even a thread a workflow opened for a known patient on email is not made verified by identify.
    const opened = openPatientConversation(r.db, { channel: 'email', address: 'someone.else@example.com', patient_id: p.id }, { kind: 'workflow', key: 'recall' });
    const after = identify(r.deps, opened.conversation.id);
    expect(after.identity).not.toBe('verified');
    expect(channelClass(null)).toBe('other');
  });

  it('three wrong answers lock verification for the day without saying which field was wrong', async () => {
    const r = await rig();
    const [a, b] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const id = inbound(r.db, 'sms', a.phone!);
    identify(r.deps, id);

    const wrongDob = verifyIdentity(r.deps, id, { first_name: a.first_name, date_of_birth: otherDay(a.date_of_birth) });
    const wrongName = verifyIdentity(r.deps, id, { first_name: `${a.first_name}x`, date_of_birth: a.date_of_birth });
    // Every failure reads the same, whichever field was wrong.
    expect(wrongDob).toEqual({ ok: false, error: 'no_match' });
    expect(wrongName).toEqual(wrongDob);
    // The third wrong answer locks.
    expect(verifyIdentity(r.deps, id, { first_name: b.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: false, error: 'locked' });
    // From then on even the right answer is locked, all day, and nothing is linked.
    clockMs += 6 * 60 * MINUTE;
    expect(verifyIdentity(r.deps, id, { first_name: a.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: false, error: 'locked' });
    expect(row(r.db, id)).toMatchObject({ patient_id: null, identity: 'unverified' });
    expect(checks(r.db, id).map((e) => e.detail.result)).toEqual(['no_match', 'no_match', 'no_match']);
    // Through the action, the model gets the locked code and its fixed hint.
    const viaAction = await runAction(r.deps, id, 'verify_identity', { first_name: a.first_name, date_of_birth: a.date_of_birth }, { actor: { kind: 'assistant' }, dryRun: false });
    expect(viaAction.ok ? 'ok' : viaAction.error).toBe('locked');

    // The next practice day starts over.
    clockMs = TUESDAY_10 + 24 * 60 * MINUTE;
    expect(verifyIdentity(r.deps, id, { first_name: a.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: true, patient_id: a.id });

    // Two wrong answers at once, from two connections, on threads that already have two: exactly one more check is
    // recorded on each, and the lock holds.
    const threads = patientsByPhone(r.db, 'many').slice(1, 13);
    expect(threads.length).toBeGreaterThanOrEqual(10);
    const work: { conversationId: number; claim: { first_name: string; date_of_birth: string } }[] = [];
    for (const members of threads) {
      const m = members[0]!;
      const conv = inbound(r.db, 'voice', m.phone!);
      identify(r.deps, conv);
      for (let i = 0; i < 2; i += 1) verifyIdentity(r.deps, conv, { first_name: m.first_name, date_of_birth: otherDay(m.date_of_birth) });
      work.push({ conversationId: conv, claim: { first_name: m.first_name, date_of_birth: otherDay(otherDay(m.date_of_birth)) } });
    }
    const [one, two] = await raceVerify(r.file, work);
    expect([...one!.errors, ...two!.errors]).toEqual([]);
    expect([...one!.results, ...two!.results].every((x) => x === 'locked')).toBe(true);
    const failures = work.map((w) => checks(r.db, w.conversationId).filter((e) => e.detail.result === 'no_match').length);
    expect(failures).toEqual(work.map(() => 3));
  });

  it('three wrong answers across SMS, WhatsApp and voice of one number lock all three for the day, and another number is unaffected', async () => {
    const r = await rig();
    const [a] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const [c] = household(r.db, 1) as [CrmPatientRow, CrmPatientRow];
    expect(c.phone).not.toBe(a.phone);
    const threads = (['sms', 'whatsapp', 'voice'] as const).map((channel) => {
      const id = inbound(r.db, channel, a.phone!);
      identify(r.deps, id);
      return id;
    });
    const right = { first_name: a.first_name, date_of_birth: a.date_of_birth };
    const wrong = { first_name: a.first_name, date_of_birth: otherDay(a.date_of_birth) };

    // One wrong answer on each channel: the third, whichever channel it comes on, locks.
    expect(threads.map((id) => verifyIdentity(r.deps, id, wrong))).toEqual([
      { ok: false, error: 'no_match' },
      { ok: false, error: 'no_match' },
      { ok: false, error: 'locked' },
    ]);
    // The right answer is locked on all three for the rest of the day, and nothing is linked.
    clockMs += 6 * 60 * MINUTE;
    for (const id of threads) {
      expect(verifyIdentity(r.deps, id, right)).toEqual({ ok: false, error: 'locked' });
      expect(row(r.db, id)).toMatchObject({ patient_id: null, identity: 'unverified' });
    }
    // Another number the same day is unaffected.
    const elsewhere = inbound(r.db, 'sms', c.phone!);
    identify(r.deps, elsewhere);
    expect(verifyIdentity(r.deps, elsewhere, { first_name: c.first_name, date_of_birth: c.date_of_birth })).toEqual({ ok: true, patient_id: c.id });
    // The next practice day starts over, on any channel.
    clockMs = TUESDAY_10 + 24 * 60 * MINUTE;
    expect(verifyIdentity(r.deps, threads[1]!, right)).toEqual({ ok: true, patient_id: a.id });
  });

  it('wrong answers at once on two channels of one number are each counted', async () => {
    const r = await rig();
    const numbers = patientsByPhone(r.db, 'many').slice(0, 12);
    expect(numbers.length).toBeGreaterThanOrEqual(10);
    const onSms: RaceWork = [];
    const onWhatsapp: RaceWork = [];
    for (const members of numbers) {
      const m = members[0]!;
      const sms = inbound(r.db, 'sms', m.phone!);
      const whatsapp = inbound(r.db, 'whatsapp', m.phone!);
      for (const id of [sms, whatsapp]) identify(r.deps, id);
      // One wrong answer already: the next is the number's second, and the one after it the third, which locks.
      expect(verifyIdentity(r.deps, sms, { first_name: m.first_name, date_of_birth: otherDay(m.date_of_birth) })).toEqual({ ok: false, error: 'no_match' });
      const claim = { first_name: m.first_name, date_of_birth: otherDay(otherDay(m.date_of_birth)) };
      onSms.push({ conversationId: sms, claim });
      onWhatsapp.push({ conversationId: whatsapp, claim });
    }
    // Both channels of each number answer wrong at the same moment, from two connections.
    const [one, two] = await raceVerify(r.file, onSms, onWhatsapp);
    expect([...one!.errors, ...two!.errors]).toEqual([]);
    expect(numbers.map((_, i) => [one!.results[i], two!.results[i]].sort())).toEqual(numbers.map(() => ['locked', 'no_match']));
    const failures = numbers.map((_, i) => [onSms[i]!, onWhatsapp[i]!].flatMap((w) => checks(r.db, w.conversationId)).filter((e) => e.detail.result === 'no_match').length);
    expect(failures).toEqual(numbers.map(() => 3));
  });

  it('a records request needs last name and date of birth confirmed in the last 30 minutes', async () => {
    const r = await rig();
    const withXray = r.mocks.store
      .list<{ patient_id: string; kind: string }>('document')
      .filter((d) => d.kind === 'xray')
      .map((d) => d.patient_id);
    const p = patientsByPhone(r.db, 'one')
      .map((h) => h[0]!)
      .find((x) => withXray.includes(x.id));
    if (!p) throw new Error('no patient with a number of their own and an x-ray');
    const id = inbound(r.db, 'sms', p.phone!);
    expect(identify(r.deps, id).identity).toBe('verified');
    const ask = () => runAction(r.deps, id, 'create_records_request', { what: 'xrays' }, { actor: { kind: 'assistant' }, dryRun: false });
    const codeOf = async (): Promise<string> => {
      const res = await ask();
      return res.ok ? 'ok' : res.error;
    };

    // Verified by the number alone is not enough.
    expect(await codeOf()).toBe('needs_dob');
    // First name and date of birth is not the confirmation; a wrong last name is not either.
    expect(verifyIdentity(r.deps, id, { first_name: p.first_name, date_of_birth: p.date_of_birth })).toEqual({ ok: true, patient_id: p.id });
    expect(await codeOf()).toBe('needs_dob');
    expect(verifyIdentity(r.deps, id, { last_name: `${p.last_name}son`, date_of_birth: p.date_of_birth })).toEqual({ ok: false, error: 'no_match' });
    expect(await codeOf()).toBe('needs_dob');
    // Last name and date of birth of the linked patient: the request goes through.
    expect(verifyIdentity(r.deps, id, { last_name: p.last_name.toLowerCase(), date_of_birth: p.date_of_birth })).toEqual({ ok: true, patient_id: p.id });
    expect(await codeOf()).toBe('ok');
    expect(checks(r.db, id).map((e) => e.detail.fields)).toEqual(['first_name,date_of_birth', 'last_name,date_of_birth', 'last_name,date_of_birth']);

    // 29 minutes on it still holds; past 30 it has to be asked again.
    clockMs += 29 * MINUTE;
    expect(await codeOf()).toBe('ok');
    clockMs += 2 * MINUTE;
    expect(await codeOf()).toBe('needs_dob');
  });

  it('a change of link ends the 30-minute records confirmation', async () => {
    const r = await rig();
    const [a, b] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const id = inbound(r.db, 'sms', a.phone!);
    identify(r.deps, id);
    // A confirms their last name and date of birth: the records window opens, for A.
    expect(verifyIdentity(r.deps, id, { last_name: a.last_name, date_of_birth: a.date_of_birth })).toEqual({ ok: true, patient_id: a.id });
    expect(recordsConfirmed(r.db, id, new Date(clockMs))).toBe(true);
    // Five minutes later B, on the same phone, gives B's own first name and date of birth: the thread is B's, and A's
    // confirmation is not B's.
    clockMs += 5 * MINUTE;
    expect(verifyIdentity(r.deps, id, { first_name: b.first_name, date_of_birth: b.date_of_birth })).toEqual({ ok: true, patient_id: b.id });
    expect(recordsConfirmed(r.db, id, new Date(clockMs))).toBe(false);
    const asked = await runAction(r.deps, id, 'create_records_request', { what: 'both' }, { actor: { kind: 'assistant' }, dryRun: true });
    expect(asked.ok ? 'ok' : asked.error).toBe('needs_dob');
  });

  it('a staff link is kept', async () => {
    const r = await rig();
    const [a, b] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const p = single(r.db);
    const staff = { kind: 'staff' as const, id: seedAgent(r.db, { first_name: 'Ilse', last_name: 'Marrow', email: 'ilse.marrow@example.com' }).id };

    // A household number staff linked to one member stays linked; without the first name and date of birth it is
    // unverified (FD-30's access amendment).
    const shared = inbound(r.db, 'sms', a.phone!);
    updateConversation(r.db, shared, { patient_id: b.id, identity: 'verified' }, staff);
    expect(identify(r.deps, shared)).toMatchObject({ patient_id: b.id, identity: 'unverified' });
    // A number on file for one patient that staff linked to someone else stays as staff left it.
    const own = inbound(r.db, 'sms', p.phone!);
    updateConversation(r.db, own, { patient_id: a.id, identity: 'unverified' }, staff);
    expect(identify(r.deps, own)).toMatchObject({ patient_id: a.id, identity: 'unverified' });
    // An email thread staff linked keeps the link.
    const mail = inbound(r.db, 'email', 'family.inbox@example.com');
    updateConversation(r.db, mail, { patient_id: p.id, identity: 'verified' }, staff);
    expect(identify(r.deps, mail)).toMatchObject({ patient_id: p.id, identity: 'verified' });
    for (const id of [own, mail]) {
      expect(listEvents(r.db, id).filter((e) => e.type === 'identified').map((e) => e.actor_kind)).toEqual(['staff']);
    }
    // The tier changed; the link is still staff's.
    expect(listEvents(r.db, shared).filter((e) => e.type === 'identified').map((e) => [e.actor_kind, e.detail.patient_id])).toEqual([
      ['staff', b.id],
      ['assistant', b.id],
    ]);
  });

  it("on a household number staff linked to one member, another member's own first name and date of birth answer no_match and leave the link", async () => {
    const r = await rig();
    const [a, b] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const staff = { kind: 'staff' as const, id: seedAgent(r.db, { first_name: 'Ilse', last_name: 'Marrow', email: 'ilse.marrow@example.com' }).id };
    const id = inbound(r.db, 'sms', a.phone!);
    updateConversation(r.db, id, { patient_id: a.id, identity: 'verified' }, staff);

    // A staff link checks only the linked member: B's own details do not move it to B.
    expect(verifyIdentity(r.deps, id, { first_name: b.first_name, date_of_birth: b.date_of_birth })).toEqual({ ok: false, error: 'no_match' });
    expect(row(r.db, id)).toMatchObject({ patient_id: a.id, identity: 'verified' });
    // With no first name and date of birth of A's own, the shared number is unverified, and still linked to A.
    expect(identify(r.deps, id)).toMatchObject({ patient_id: a.id, identity: 'unverified' });
    expect(checks(r.db, id).map((e) => e.detail.result)).toEqual(['no_match']);
    expect(listEvents(r.db, id).filter((e) => e.type === 'identified').map((e) => [e.actor_kind, e.detail.patient_id])).toEqual([
      ['staff', a.id],
      ['assistant', a.id],
    ]);
  });

  // FD-30's access amendment (.agents/FD-25/consultant.md Q1; FD-100 review M1).
  it('a name and date of birth never verify a staff link to an off-file number', async () => {
    const r = await rig();
    const [a] = household(r.db) as [CrmPatientRow];
    const p = single(r.db);
    const staff = { kind: 'staff' as const, id: seedAgent(r.db, { first_name: 'Ilse', last_name: 'Marrow', email: 'ilse.marrow@example.com' }).id };
    const id = inbound(r.db, 'sms', p.phone!);
    updateConversation(r.db, id, { patient_id: a.id, identity: 'unverified' }, staff);

    expect(verifyIdentity(r.deps, id, { first_name: a.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: false, error: 'not_allowed' });
    const viaAction = await runAction(r.deps, id, 'verify_identity', { first_name: a.first_name, date_of_birth: a.date_of_birth }, { actor: { kind: 'assistant' }, dryRun: false });
    expect(viaAction.ok ? 'ok' : viaAction.error).toBe('not_allowed');
    expect(checks(r.db, id)).toEqual([]);
    expect(row(r.db, id)).toMatchObject({ patient_id: a.id, identity: 'unverified' });
    expect(identify(r.deps, id)).toMatchObject({ patient_id: a.id, identity: 'unverified' });
  });

  it('a staff link on a shared number is verified only by a first name and date of birth, and lapses like a household pick', async () => {
    const r = await rig();
    const [a, b] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const staff = { kind: 'staff' as const, id: seedAgent(r.db, { first_name: 'Ilse', last_name: 'Marrow', email: 'ilse.marrow@example.com' }).id };
    const id = inbound(r.db, 'sms', a.phone!);
    updateConversation(r.db, id, { patient_id: b.id, identity: 'unverified' }, staff);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: b.id, identity: 'unverified' });

    clockMs += 2 * MINUTE;
    expect(verifyIdentity(r.deps, id, { first_name: b.first_name, date_of_birth: b.date_of_birth })).toEqual({ ok: true, patient_id: b.id });
    expect(identify(r.deps, id)).toMatchObject({ patient_id: b.id, identity: 'verified' });
    // The patient keeps writing: the pick stands.
    clockMs += 20 * MINUTE;
    inbound(r.db, 'sms', a.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: b.id, identity: 'verified' });
    // Thirty-one quiet minutes: unverified again, the link kept.
    clockMs += 31 * MINUTE;
    inbound(r.db, 'sms', a.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: b.id, identity: 'unverified' });
    // Another member's details never move a staff link.
    expect(verifyIdentity(r.deps, id, { first_name: a.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: false, error: 'no_match' });
    expect(row(r.db, id)).toMatchObject({ patient_id: b.id, identity: 'unverified' });
  });

  it('a verified staff link whose number gains a second patient drops to unverified at the next message', async () => {
    const r = await rig();
    const p = single(r.db);
    const staff = { kind: 'staff' as const, id: seedAgent(r.db, { first_name: 'Ilse', last_name: 'Marrow', email: 'ilse.marrow@example.com' }).id };
    const id = inbound(r.db, 'sms', p.phone!);
    updateConversation(r.db, id, { patient_id: p.id, identity: 'verified' }, staff);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'verified' });

    // A sync brings a household member on the same number.
    const like = r.mocks.store.list<Patient>('patient').find((x) => x.id === p.id)!;
    r.mocks.store.put('patient', 'pat_t950', { ...like, id: 'pat_t950', first_name: 'Corvin', date_of_birth: '2012-06-07' });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    expect(r.db.prepare('SELECT COUNT(*) FROM crm_patients WHERE phone = ?').pluck().get(p.phone)).toBe(2);

    clockMs += MINUTE;
    inbound(r.db, 'sms', p.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });
    // Then it follows the shared-number rule: the linked patient's own details verify it.
    expect(verifyIdentity(r.deps, id, { first_name: p.first_name, date_of_birth: p.date_of_birth })).toEqual({ ok: true, patient_id: p.id });
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'verified' });
  });

  it('a staff link reads unverified once its number no longer holds the patient; on voice the number alone never verifies it', async () => {
    const r = await rig();
    const p = single(r.db);
    const q = single(r.db, 1);
    const staff = { kind: 'staff' as const, id: seedAgent(r.db, { first_name: 'Ilse', last_name: 'Marrow', email: 'ilse.marrow@example.com' }).id };

    // SMS: P alone holds the number, so the staff link is verified.
    const id = inbound(r.db, 'sms', p.phone!);
    updateConversation(r.db, id, { patient_id: p.id, identity: 'verified' }, staff);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'verified' });

    // A sync moves P's mobile elsewhere: whoever writes from the old number is no longer known to be P.
    const moved = '+16025550187';
    expect(r.db.prepare('SELECT COUNT(*) FROM crm_patients WHERE phone = ?').pluck().get(moved)).toBe(0);
    const like = r.mocks.store.list<Patient>('patient').find((x) => x.id === p.id)!;
    r.mocks.store.put('patient', p.id, { ...like, phone: moved });
    expect((await runFullSync(r.deps)).ok).toBe(true);
    expect(r.db.prepare('SELECT phone FROM crm_patients WHERE id = ?').pluck().get(p.id)).toBe(moved);

    clockMs += MINUTE;
    inbound(r.db, 'sms', p.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });
    // A verified-only action is refused (needs_dob: the tier is unverified on a phone), and P's own details cannot
    // verify it again, since the number does not hold P.
    const overview = await runAction(r.deps, id, 'get_patient_overview', {}, { actor: { kind: 'assistant' }, dryRun: false });
    expect(overview.ok ? 'ok' : overview.error).toBe('needs_dob');
    const again = await runAction(r.deps, id, 'verify_identity', { first_name: p.first_name, date_of_birth: p.date_of_birth }, { actor: { kind: 'assistant' }, dryRun: false });
    expect(again.ok ? 'ok' : again.error).toBe('not_allowed');
    expect(row(r.db, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });

    // Voice: a number only Q holds, linked by staff unverified, stays unverified (§11.1 asks more on a call).
    const call = inbound(r.db, 'voice', q.phone!);
    updateConversation(r.db, call, { patient_id: q.id, identity: 'unverified' }, staff);
    expect(identify(r.deps, call)).toMatchObject({ patient_id: q.id, identity: 'unverified' });
    expect(row(r.db, call)).toMatchObject({ patient_id: q.id, identity: 'unverified' });
  });
});

describe('identity on a call (F1, §11.1)', () => {
  const assistant = { actor: { kind: 'assistant' as const }, dryRun: false };

  it('a voice conversation on a number only one patient holds stays unverified', async () => {
    const r = await rig();
    const p = single(r.db);
    const id = inbound(r.db, 'voice', p.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });
    // Turn after turn: the number alone never raises it.
    clockMs += MINUTE;
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });
    expect(listEvents(r.db, id).filter((e) => e.type === 'identified').map((e) => e.detail)).toEqual([{ patient_id: p.id, identity: 'unverified' }]);
  });

  it('a caller ID on file links but does not verify', async () => {
    const r = await rig();
    const p = single(r.db);
    const id = inbound(r.db, 'voice', p.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });
    // The text channels' check (a first name and date of birth) is not enough on a call: it needs the last name.
    expect(verifyIdentity(r.deps, id, { first_name: p.first_name, date_of_birth: p.date_of_birth })).toEqual({ ok: false, error: 'no_match' });
    expect(row(r.db, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });
    // A household number links nobody.
    const [a] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const shared = inbound(r.db, 'voice', a.phone!);
    expect(identify(r.deps, shared)).toMatchObject({ patient_id: null, identity: 'unverified' });
    // A number on file for nobody is unknown.
    expect(r.db.prepare("SELECT COUNT(*) FROM crm_patients WHERE phone = '+16025550181'").pluck().get()).toBe(0);
    expect(identify(r.deps, inbound(r.db, 'voice', '+16025550181'))).toMatchObject({ patient_id: null, identity: 'unknown' });
  });

  it('last name and date of birth verify the call; the next call starts unverified', async () => {
    const r = await rig();
    const p = single(r.db);
    const id = inbound(r.db, 'voice', p.phone!);
    identify(r.deps, id);
    expect(verifyIdentity(r.deps, id, { last_name: p.last_name, date_of_birth: p.date_of_birth })).toEqual({ ok: true, patient_id: p.id });
    expect(row(r.db, id)).toMatchObject({ patient_id: p.id, identity: 'verified' });
    // Verified for the rest of this call, turn after turn.
    clockMs += MINUTE;
    inbound(r.db, 'voice', p.phone!);
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'verified' });
    // The call ends: the next one starts over, linked by caller ID only.
    expect(endCallVerification(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });
    expect(identify(r.deps, id)).toMatchObject({ patient_id: p.id, identity: 'unverified' });
    expect(listEvents(r.db, id).at(-1)).toMatchObject({ type: 'identified', actor_kind: 'system' });

    // A household: first name, last name and date of birth pick one member, and the pick ends with the call.
    const [a] = household(r.db) as [CrmPatientRow, CrmPatientRow];
    const shared = inbound(r.db, 'voice', a.phone!);
    identify(r.deps, shared);
    expect(verifyIdentity(r.deps, shared, { first_name: a.first_name, date_of_birth: a.date_of_birth })).toEqual({ ok: false, error: 'no_match' });
    expect(verifyIdentity(r.deps, shared, { first_name: a.first_name, last_name: a.last_name, date_of_birth: a.date_of_birth })).toEqual({ ok: true, patient_id: a.id });
    expect(endCallVerification(r.deps, shared)).toMatchObject({ patient_id: null, identity: 'unverified' });

    // A staff link is kept at the end of a call; only its tier drops.
    const q = single(r.db, 1);
    const staff = { kind: 'staff' as const, id: seedAgent(r.db, { first_name: 'Odile', last_name: 'Prentiss', email: 'odile.prentiss@example.com' }).id };
    const linked = inbound(r.db, 'voice', q.phone!);
    updateConversation(r.db, linked, { patient_id: q.id, identity: 'verified' }, staff);
    expect(endCallVerification(r.deps, linked)).toMatchObject({ patient_id: q.id, identity: 'unverified' });
  });

  it("a spoofed caller ID cannot read the patient's visits", async () => {
    const r = await rig();
    const p = single(r.db);
    // Someone dials with the patient's number shown: linked by caller ID, and nothing more.
    const id = inbound(r.db, 'voice', p.phone!);
    identify(r.deps, id);
    for (const name of ['get_patient_overview', 'create_records_request']) {
      const input = name === 'create_records_request' ? { what: 'xrays' } : {};
      const r1 = await runAction(r.deps, id, name, input, assistant);
      expect(r1.ok ? 'ok' : r1.error, name).toBe('needs_dob');
    }
    // A wrong last name verifies nothing.
    const wrong = await runAction(r.deps, id, 'verify_identity', { last_name: `${p.last_name}x`, date_of_birth: p.date_of_birth }, assistant);
    expect(wrong).toMatchObject({ ok: true, value: { verified: false } });
    expect(row(r.db, id).identity).toBe('unverified');
  });
});
