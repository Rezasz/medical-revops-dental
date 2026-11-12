import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, seedAgent, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type ConversationRow } from '../contracts.js';
import { getConversation, listEvents } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { IncompleteNote, Patient } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { signIncompleteNote } from '../mocks/dentrix/write.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { saveSettings, seedWorkflows } from '../workflows/store.js';
import { runAction } from './run.js';
import { getCheck } from './store.js';
import { UNSIGNED_NOTES_SEED } from './unsignedNotes.js';
import { exceptionView, findException } from './view.js';

// Tuesday 2026-11-10 04:59 practice time (UTC-7, no daylight saving); the office opens at 07:30.
const T0 = '2026-11-10T11:59:00.000Z';
const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const move = (date: string, time: string): void => {
  const d = at(date, time).getTime();
  setClockForTests(() => d);
};

// Invented patients; the providers are the mock dataset's own, and their names are only ever read back from the mirror.
const PATIENTS = ['p_u001', 'p_u002', 'p_u003', 'p_u004'];
const FIRST = 'Zephyrine';
const LAST = 'Quillfeather';
const person = (id: string): Patient => ({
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
  insurance: null,
  recall_type: null,
  recall_due: null,
  last_visit: null,
  medical_alert: false,
  status: 'active',
  created_at: '2024-01-01T10:00:00.000Z',
  updated_at: '2024-01-01T10:00:00.000Z',
});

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

interface Rig {
  deps: TestDeps;
  mocks: RunningMocks;
  logs: ReturnType<typeof captureLogger>;
  /** two providers of the mock dataset, and their display names as the mirror holds them */
  prov: { a: string; b: string; nameA: string; nameB: string };
  /** lists a note in the mock */
  list(id: string, o: { patient: string; provider: string; date: string; missing: IncompleteNote['missing'] }): void;
  sign(id: string): void;
  tick(date: string, time: string): Promise<void>;
  items(): ConversationRow[];
  counts(job: 'scan' | 'follow'): Record<string, number>;
  runs(job: 'scan' | 'follow'): number;
  act(id: number, name: string, dry?: boolean): ReturnType<typeof runAction>;
}

async function rig(opts: { settings?: Record<string, unknown> } = {}): Promise<Rig> {
  restore = freezeClock(T0);
  const mocks = (mocksUp = await startMocks({ modules: [dentrixModule] }));
  for (const kind of ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']) {
    for (const d of mocks.store.list<{ id?: string; patient_id?: string }>(kind)) mocks.store.remove(kind, (d.id ?? d.patient_id) as string);
  }
  for (const id of PATIENTS) mocks.store.put('patient', id, person(id));
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const logs = captureLogger();
  made = makeDeps({ env, log: logs.log });
  const { deps } = made;
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(deps)).ok).toBe(true);
  createTeam(deps.db, { key: 'clinical', name: 'Clinical' });
  expect(seedWorkflows(deps.db, 'atlantic', [UNSIGNED_NOTES_SEED]).written).toEqual(['unsigned_notes']);
  if (opts.settings) saveSettings(deps.db, 'unsigned_notes', opts.settings, { kind: 'system' });
  const staff = seedAgent(deps.db, { first_name: 'Oriel', last_name: 'Quast', role: 'staff' });
  const providers = deps.db.prepare('SELECT id, name FROM crm_providers ORDER BY id').all() as { id: string; name: string }[];
  const [a, b] = providers;
  if (!a || !b) throw new Error('the mock dataset has fewer than two providers');
  return {
    deps,
    mocks,
    logs,
    prov: { a: a.id, b: b.id, nameA: a.name, nameB: b.name },
    list(id, o) {
      const note: IncompleteNote = { id, appointment_id: `a_${id}`, patient_id: o.patient, provider_id: o.provider, date: o.date, missing: o.missing };
      mocks.store.put('incomplete_note', id, note);
    },
    sign: (id) => signIncompleteNote(mocks.ctx, id),
    async tick(date, time) {
      move(date, time);
      await deps.scheduler.tick();
    },
    items: () =>
      (deps.db.prepare("SELECT id FROM conversations WHERE kind = 'operations' AND ops_type = 'exc_unsigned_note' ORDER BY id").pluck().all() as number[]).map((id) => getConversation(deps.db, id) as ConversationRow),
    counts: (job) => JSON.parse(deps.db.prepare("SELECT last_counts FROM exception_runs WHERE check_key = 'unsigned_notes' AND job = ?").pluck().get(job) as string) as Record<string, number>,
    runs: (job) => logs.lines().filter((l) => l.msg === 'exception run' && l.workflow === 'unsigned_notes' && l.job === job).length,
    act: (id, name, dry = false) => runAction(deps, id, name, { dry_run: dry }, { kind: 'staff', staff_id: staff.id, role: 'staff' }, new AbortController().signal),
  };
}

const viewOf = async (r: Rig, id: number) => exceptionView(r.deps, findException(r.deps.db, id) as NonNullable<ReturnType<typeof findException>>, new Date(), new AbortController().signal);
const refOf = (i: ConversationRow): string => String(i.ops_ref);

describe('unsigned clinical notes', () => {
  it('the 05:00 scan raises one item per listed note, by provider and date, with no patient name in the title', async () => {
    const r = await rig();
    r.list('n_t01', { patient: 'p_u001', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    r.list('n_t02', { patient: 'p_u002', provider: r.prov.b, date: '2026-11-09', missing: 'procedure_note' });
    r.list('n_t03', { patient: 'p_u003', provider: r.prov.a, date: '2026-11-06', missing: 'signature' });
    r.list('n_t04', { patient: 'p_u004', provider: 'prov_gone', date: '2026-11-09', missing: 'signature' });

    // One minute before 05:00 nothing runs.
    await r.tick('2026-11-10', '04:59');
    expect(r.items()).toHaveLength(0);
    expect(r.runs('scan')).toBe(0);

    await r.tick('2026-11-10', '05:00');
    expect(r.counts('scan')).toEqual({ checked: 4, failed: 4, cleared: 0 });
    // The mock lists oldest visit first, so items are matched by their note.
    const byNote = Object.fromEntries(r.items().map((i) => [refOf(i).replace('exc:unsigned_notes:note:', ''), i])) as Record<string, ConversationRow>;
    expect(Object.keys(byNote).sort()).toEqual(['n_t01', 'n_t02', 'n_t03', 'n_t04']);
    expect(Object.entries(byNote).map(([k, i]) => [k, i.title]).sort()).toEqual([
      ['n_t01', `Note not signed · ${r.prov.nameA} · Mon, Nov 9`],
      ['n_t02', `Procedure note missing · ${r.prov.nameB} · Mon, Nov 9`],
      ['n_t03', `Note not signed · ${r.prov.nameA} · Fri, Nov 6`],
      ['n_t04', 'Note not signed · a provider · Mon, Nov 9'],
    ]);
    const clinical = r.deps.db.prepare("SELECT id FROM teams WHERE key = 'clinical'").pluck().get();
    const patientOf: Record<string, string> = { n_t01: 'p_u001', n_t02: 'p_u002', n_t03: 'p_u003', n_t04: 'p_u004' };
    for (const [note, i] of Object.entries(byNote)) {
      expect(i).toMatchObject({ status: 'open', ops_type: 'exc_unsigned_note', patient_id: patientOf[note], promise_kind: 'due', team_id: clinical });
      expect(JSON.stringify(i)).not.toMatch(new RegExp(`${FIRST}|${LAST}`));
    }
    // The stored row holds ids and codes: never a provider's or a patient's name.
    const row = getCheck(r.deps.db, 'unsigned_notes', 'note:n_t01');
    expect(row).toMatchObject({ state: 'unsigned', patient_id: 'p_u001', appointment_id: 'a_n_t01', data: { provider_id: r.prov.a, missing: 'signature', date: '2026-11-09', line: 'listed' } });
    expect(JSON.stringify(row)).not.toContain(r.prov.nameA);
    expect(r.logs.text()).not.toMatch(new RegExp(`${FIRST}|${LAST}|example\\.com|${r.prov.nameA}`));

    // The card: the failing line names what Dentrix says; the visit line names the provider.
    const v = await viewOf(r, (byNote.n_t02 as ConversationRow).id);
    expect(v.checklist).toEqual([
      { id: 'listed', label: 'Dentrix lists the note', state: 'failed', detail: 'Dentrix lists this note as missing its procedure note' },
      { id: 'visit', label: 'The visit', state: 'ok', detail: `Completed Mon, Nov 9 with ${r.prov.nameB}` },
    ]);
    expect(v.actions.map((a) => [a.name, a.label, a.primary])).toEqual([['mark_signed', 'Mark signed in Dentrix', true]]);
    expect((await viewOf(r, (byNote.n_t01 as ConversationRow).id)).checklist[0]).toMatchObject({ state: 'failed', detail: 'Dentrix lists this note as unsigned' });
  });

  it('a note signed through the mock clears its item on the next follow', async () => {
    const r = await rig();
    r.list('n_t01', { patient: 'p_u001', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    r.list('n_t02', { patient: 'p_u002', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    await r.tick('2026-11-10', '05:00');
    expect(r.items().map((i) => i.status)).toEqual(['open', 'open']);

    r.sign('n_t01');
    // A note written after the scan waits for the night: the follow only clears.
    r.list('n_t05', { patient: 'p_u003', provider: r.prov.a, date: '2026-11-10', missing: 'signature' });
    // The follow runs while the office is open: nothing at 05:30.
    await r.tick('2026-11-10', '05:30');
    expect(r.runs('follow')).toBe(0);
    expect(r.items().map((i) => i.status)).toEqual(['open', 'open']);

    await r.tick('2026-11-10', '07:30');
    expect(r.runs('follow')).toBe(1);
    expect(r.counts('follow')).toEqual({ checked: 2, failed: 0, cleared: 1 });
    const [signed, still] = r.items() as [ConversationRow, ConversationRow];
    expect(r.items()).toHaveLength(2);
    expect([signed.status, still.status]).toEqual(['resolved', 'open']);
    expect(getCheck(r.deps.db, 'unsigned_notes', 'note:n_t01')?.state).toBe('cleared');
    expect(listEvents(r.deps.db, signed.id).filter((e) => e.type === 'exception').map((e) => ({ outcome: e.detail.outcome, actor: e.actor_kind }))).toEqual([
      { outcome: 'raised', actor: 'workflow' },
      { outcome: 'signed_in_dentrix', actor: 'workflow' },
    ]);

    // Every 30 minutes: not at 07:50, again at 08:00.
    await r.tick('2026-11-10', '07:50');
    expect(r.runs('follow')).toBe(1);
    await r.tick('2026-11-10', '08:00');
    expect(r.runs('follow')).toBe(2);
    expect(r.items()).toHaveLength(2);

    // The next night's scan takes the new note.
    await r.tick('2026-11-11', '05:00');
    expect(r.items()).toHaveLength(3);
    expect(r.counts('scan')).toEqual({ checked: 2, failed: 1, cleared: 0 });
  });

  it('mark signed re-checks Dentrix: still listed is refused, signed resolves', async () => {
    const r = await rig();
    r.list('n_t01', { patient: 'p_u001', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    r.list('n_t02', { patient: 'p_u002', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    await r.tick('2026-11-10', '05:00');
    const [one, two] = r.items() as [ConversationRow, ConversationRow];

    // Still listed: answered, the item stays, and the failing line carries the sentence.
    const refused = await r.act(one.id, 'mark_signed');
    expect(refused).toMatchObject({ ok: true, outcome: 'still_listed', view: { resolved: false } });
    if (!refused.ok) throw new Error('unreachable');
    expect(refused.view.checklist[0]).toEqual({ id: 'listed', label: 'Dentrix lists the note', state: 'failed', detail: 'Dentrix still lists this note as unsigned. Sign it in Dentrix, then try again.' });
    expect(getConversation(r.deps.db, one.id)?.status).toBe('open');
    expect(getCheck(r.deps.db, 'unsigned_notes', 'note:n_t01')).toMatchObject({ state: 'unsigned', data: { listed: 'still_listed' } });
    // The code is stored, never the sentence.
    expect(JSON.stringify(getCheck(r.deps.db, 'unsigned_notes', 'note:n_t01')?.data)).not.toContain('Sign it in Dentrix');

    // A dry run writes nothing, even to a note that is signed now.
    r.sign('n_t01');
    const dry = await r.act(one.id, 'mark_signed', true);
    expect(dry).toMatchObject({ ok: true, outcome: 'signed', dry_run: true, view: { resolved: false } });
    expect(getConversation(r.deps.db, one.id)?.status).toBe('open');

    // Signed in Dentrix: the click resolves it. The other note, still listed, is not touched by it.
    const done = await r.act(one.id, 'mark_signed');
    expect(done).toMatchObject({ ok: true, outcome: 'signed', dry_run: false, view: { resolved: true } });
    expect(getConversation(r.deps.db, one.id)?.status).toBe('resolved');
    expect(getConversation(r.deps.db, two.id)?.status).toBe('open');
    expect(listEvents(r.deps.db, one.id).filter((e) => e.type === 'exception').map((e) => e.detail.outcome)).toEqual(['raised', 'still_listed', 'signed', 'signed']);
    expect(refOf(one)).toBe('exc:unsigned_notes:note:n_t01');
    // The refusal is two clicks on one item and wrote no connector write: the note's provider list is all the mock saw.
    expect(r.mocks.store.list('incomplete_note')).toHaveLength(1);
  });

  it('a second scan raises nothing new; a three-day jump scans once', async () => {
    const r = await rig();
    r.list('n_t01', { patient: 'p_u001', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    await r.tick('2026-11-10', '05:00');
    expect(r.runs('scan')).toBe(1);

    // Later the same day, and with another note listed: the day's scan is taken, so nothing is read again.
    r.list('n_t02', { patient: 'p_u002', provider: r.prov.a, date: '2026-11-10', missing: 'signature' });
    await r.tick('2026-11-10', '05:10');
    await r.tick('2026-11-10', '06:00');
    expect(r.runs('scan')).toBe(1);
    expect(r.items()).toHaveLength(1);

    // Friday: three days on, one scan, and it raises the new note once.
    await r.tick('2026-11-13', '05:00');
    expect(r.runs('scan')).toBe(2);
    expect(r.items()).toHaveLength(2);
    expect(r.counts('scan')).toEqual({ checked: 2, failed: 1, cleared: 0 });
    await r.tick('2026-11-13', '05:30');
    expect(r.runs('scan')).toBe(2);
    expect(r.items()).toHaveLength(2);
  });

  it("the scan runs at the setting's time", async () => {
    const r = await rig({ settings: { team_key: 'clinical', at: '06:30' } });
    r.list('n_t01', { patient: 'p_u001', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    await r.tick('2026-11-10', '05:00');
    expect(r.items()).toHaveLength(0);
    await r.tick('2026-11-10', '06:30');
    expect(r.items()).toHaveLength(1);
  });

  it('without a pms connector nothing is scanned and open items stay', async () => {
    const r = await rig();
    r.list('n_t01', { patient: 'p_u001', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    await r.tick('2026-11-10', '05:00');
    expect(r.items()).toHaveLength(1);

    // The connector goes away, and the note is signed meanwhile: the item cannot be checked, so it stays.
    r.sign('n_t01');
    r.deps.db.prepare("UPDATE integrations SET enabled = 0 WHERE kind = 'connector' AND role = 'pms'").run();
    r.deps.connectors.reload();
    await r.tick('2026-11-11', '05:00');
    await r.tick('2026-11-11', '08:00');
    expect(r.counts('scan')).toEqual({ checked: 0, failed: 0, cleared: 0 });
    expect(r.counts('follow')).toEqual({ checked: 0, failed: 0, cleared: 0 });
    expect(r.items().map((i) => i.status)).toEqual(['open']);
    expect(getCheck(r.deps.db, 'unsigned_notes', 'note:n_t01')?.state).toBe('unsigned');
  });

  it('the follow clears only the notes Dentrix no longer lists, whatever their provider', async () => {
    const r = await rig();
    r.list('n_r01', { patient: 'p_u001', provider: r.prov.a, date: '2026-11-09', missing: 'signature' });
    r.list('n_r02', { patient: 'p_u002', provider: r.prov.b, date: '2026-11-09', missing: 'signature' });
    await r.tick('2026-11-10', '05:00');
    const byNote = Object.fromEntries(r.items().map((i) => [refOf(i).replace('exc:unsigned_notes:note:', ''), i])) as Record<string, ConversationRow>;

    // The first provider's note is signed; the second provider's is still listed in Dentrix.
    r.sign('n_r01');
    await r.tick('2026-11-10', '07:30');
    expect(r.counts('follow')).toEqual({ checked: 2, failed: 0, cleared: 1 });
    expect((byNote.n_r01 && getConversation(r.deps.db, byNote.n_r01.id))?.status).toBe('resolved');
    expect((byNote.n_r02 && getConversation(r.deps.db, byNote.n_r02.id))?.status).toBe('open');
    expect(getCheck(r.deps.db, 'unsigned_notes', 'note:n_r02')?.state).toBe('unsigned');
  });
});
