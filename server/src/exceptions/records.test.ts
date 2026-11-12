import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, seedAgent, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { PRACTICE_TIME_ZONE, type ConversationRow } from '../contracts.js';
import { addEvent, getConversation, listEvents, openPatientConversation } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { runFullSync } from '../crm/sync.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { addBusinessDays } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { saveSettings, seedWorkflows } from '../workflows/store.js';
import { RECORDS_SEED } from './records.js';
import { runAction } from './run.js';
import { getCheck, getRunState } from './store.js';
import { exceptionView, findException } from './view.js';

// Tuesday 2026-11-10 04:59 practice time (UTC-7, no daylight saving).
const T0 = '2026-11-10T11:59:00.000Z';
const at = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const move = (date: string, time: string): void => {
  const d = at(date, time).getTime();
  setClockForTests(() => d);
};

const PATIENT = 'p_r001';
// Invented: nothing here is a real person, and the title must carry neither name.
const FIRST = 'Zephyrine';
const LAST = 'Quillfeather';

const person = (id: string): Patient => ({
  id,
  first_name: FIRST,
  last_name: LAST,
  date_of_birth: '1984-03-02',
  phone: '+16025550142',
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
  logs: ReturnType<typeof captureLogger>;
  /** a records_request event on a new thread of the patient; returns the thread id and the event id */
  request(requestId: string, what: 'records' | 'xrays' | 'both', to: 'patient' | 'office'): { conversation: number; event: number };
  tick(date: string, time: string): Promise<void>;
  items(): ConversationRow[];
  counts(): Record<string, number>;
  act(id: number, name: string, input?: Record<string, unknown>): ReturnType<typeof runAction>;
}

const STAFF_ACTOR = { kind: 'system' } as const;

async function rig(opts: { settings?: Record<string, unknown> } = {}): Promise<Rig> {
  restore = freezeClock(T0);
  const mocks = (mocksUp = await startMocks({ modules: [dentrixModule] }));
  for (const kind of ['patient', 'appointment', 'treatment_plan', 'balance', 'waitlist', 'document', 'incomplete_note']) {
    for (const d of mocks.store.list<{ id?: string; patient_id?: string }>(kind)) mocks.store.remove(kind, (d.id ?? d.patient_id) as string);
  }
  mocks.store.put('patient', PATIENT, person(PATIENT));
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_DENTRIX_TOKEN: mocks.token('dentrix') });
  const logs = captureLogger();
  made = makeDeps({ env, log: logs.log });
  const { deps } = made;
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  expect((await runFullSync(deps)).ok).toBe(true);
  createTeam(deps.db, { key: 'front_office', name: 'Front Office' });
  expect(seedWorkflows(deps.db, 'atlantic', [RECORDS_SEED]).written).toEqual(['records_requests']);
  if (opts.settings) saveSettings(deps.db, 'records_requests', opts.settings, { kind: 'system' });
  const staff = seedAgent(deps.db, { first_name: 'Oriel', last_name: 'Quast', role: 'staff' });
  let n = 0;
  return {
    deps,
    logs,
    request(requestId, what, to) {
      n += 1;
      const conv = openPatientConversation(deps.db, { channel: 'sms', address: `+1602555${String(100 + n).padStart(4, '0')}`, patient_id: PATIENT }, STAFF_ACTOR).conversation;
      const ev = addEvent(deps.db, conv.id, 'records_request', { request_id: requestId, what, to, via: 'assistant' }, { kind: 'assistant' });
      return { conversation: conv.id, event: ev.id };
    },
    async tick(date, time) {
      move(date, time);
      await deps.scheduler.tick();
    },
    items: () =>
      (deps.db.prepare("SELECT id FROM conversations WHERE kind = 'operations' AND ops_type = 'exc_records' ORDER BY id").pluck().all() as number[]).map((id) => getConversation(deps.db, id) as ConversationRow),
    counts: () => JSON.parse(deps.db.prepare("SELECT last_counts FROM exception_runs WHERE check_key = 'records_requests' AND job = 'scan'").pluck().get() as string) as Record<string, number>,
    act: (id, name, input = {}) => runAction(deps, id, name, { input }, { kind: 'staff', staff_id: staff.id, role: 'staff' }, new AbortController().signal),
  };
}

const viewOf = async (r: Rig, id: number) => exceptionView(r.deps, findException(r.deps.db, id) as NonNullable<ReturnType<typeof findException>>, new Date(), new AbortController().signal);

describe('records requests', () => {
  it('a records_request event raises one item for Front Office with the patient linked; the cursor moves past it', async () => {
    const r = await rig();
    const { conversation, event } = r.request('rr_t001', 'xrays', 'patient');
    await r.tick('2026-11-10', '05:00');

    const items = r.items();
    expect(items).toHaveLength(1);
    const item = items[0] as ConversationRow;
    expect(item).toMatchObject({ status: 'open', ops_type: 'exc_records', ops_ref: 'exc:records_requests:rr:rr_t001', title: 'Send records · X-rays · to the patient', promise_kind: 'due', patient_id: PATIENT });
    expect(item.team_id).toBe(r.deps.db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get());
    expect(JSON.stringify(item)).not.toMatch(new RegExp(`${FIRST}|${LAST}`));
    expect(getCheck(r.deps.db, 'records_requests', 'rr:rr_t001')).toMatchObject({ state: 'to_send', patient_id: PATIENT, data: { conversation_id: conversation, what: 'xrays', to: 'patient' } });
    expect(getRunState(r.deps.db, 'records_requests', 'scan')?.cursor).toBe(event);
    expect(r.counts()).toEqual({ checked: 1, failed: 1, cleared: 0 });

    // Five minutes on: nothing new is read, and the cursor stays where it was.
    await r.tick('2026-11-10', '05:05');
    expect(r.items()).toHaveLength(1);
    expect(r.counts()).toEqual({ checked: 0, failed: 0, cleared: 0 });
    expect(getRunState(r.deps.db, 'records_requests', 'scan')?.cursor).toBe(event);

    // A second request is the only event the next scan reads. A repeated request id holds a row already: nothing more.
    r.request('rr_t002', 'both', 'patient');
    const repeat = r.request('rr_t002', 'both', 'patient');
    await r.tick('2026-11-10', '05:10');
    expect(r.counts()).toEqual({ checked: 2, failed: 1, cleared: 0 });
    expect(r.items().map((i) => i.title)).toEqual(['Send records · X-rays · to the patient', 'Send records · Records and x-rays · to the patient']);
    expect(getRunState(r.deps.db, 'records_requests', 'scan')?.cursor).toBe(repeat.event);

    // One line per job, ids and counts only.
    const lines = r.logs.lines().filter((l) => l.msg === 'exception run' && l.workflow === 'records_requests');
    expect(lines).toHaveLength(3);
    expect(r.logs.text()).not.toMatch(new RegExp(`${FIRST}|${LAST}|example\\.com`));
  });

  it('the scan reads at most 100 events a run, in id order, and the next run goes on from there', async () => {
    const r = await rig();
    for (let i = 0; i < 101; i += 1) r.request(`rr_b${String(i).padStart(3, '0')}`, 'records', 'patient');
    await r.tick('2026-11-10', '05:00');
    expect(r.counts()).toEqual({ checked: 100, failed: 100, cleared: 0 });
    expect(r.items()).toHaveLength(100);
    await r.tick('2026-11-10', '05:05');
    expect(r.counts()).toEqual({ checked: 1, failed: 1, cleared: 0 });
    expect(r.items()).toHaveLength(101);
    expect(r.items().at(-1)?.ops_ref).toBe('exc:records_requests:rr:rr_b100');
  });

  it('to another office leaves the recipient line to do and links the conversation', async () => {
    const r = await rig();
    const { conversation } = r.request('rr_t010', 'records', 'office');
    const other = r.request('rr_t011', 'records', 'patient');
    await r.tick('2026-11-10', '05:00');
    const [office, patient] = r.items() as [ConversationRow, ConversationRow];
    expect(office.title).toBe('Send records · Records · to another office');

    const v = await viewOf(r, office.id);
    const line = (id: string) => v.checklist.find((l) => l.id === id);
    expect(v.checklist.map((l) => l.id)).toEqual(['identity', 'recipient', 'documents', 'sent']);
    expect(line('recipient')).toMatchObject({ state: 'todo', detail: 'Confirm where to send — named in the conversation' });
    expect(line('identity')).toMatchObject({ state: 'ok', detail: 'Checked before the request: last name and date of birth, or a staff approval' });
    expect(line('documents')).toMatchObject({ state: 'ok', detail: 'Records' });
    expect(line('sent')).toMatchObject({ state: 'todo' });
    expect(v.facts).toContainEqual({ label: 'Conversation', value: `/inbox/${conversation}` });
    expect(v.state_label).toBe('To send');

    // To the patient: the recipient line is done, and the patient is the recipient.
    const vp = await viewOf(r, patient.id);
    expect(vp.checklist.find((l) => l.id === 'recipient')).toMatchObject({ state: 'ok', detail: 'The patient' });
    expect(vp.facts).toContainEqual({ label: 'Conversation', value: `/inbox/${other.conversation}` });
    // Names come from the mirror at read time and never into what the check stores.
    expect(JSON.stringify(getCheck(r.deps.db, 'records_requests', 'rr:rr_t010'))).not.toMatch(new RegExp(`${FIRST}|${LAST}`));
  });

  it('mark sent resolves with the method; cancel resolves with no send', async () => {
    const r = await rig();
    r.request('rr_t020', 'xrays', 'patient');
    r.request('rr_t021', 'xrays', 'patient');
    r.request('rr_t022', 'xrays', 'patient');
    await r.tick('2026-11-10', '05:00');
    const [a, b, c] = r.items() as [ConversationRow, ConversationRow, ConversationRow];
    const v = await viewOf(r, a.id);
    expect(v.actions.map((x) => [x.name, x.primary, x.confirm])).toEqual([
      ['mark_sent', true, 'Mark these records sent?'],
      ['cancel', false, null],
    ]);
    expect(v.actions[0]?.fields).toEqual([
      { name: 'method', label: 'How were they sent?', type: 'enum', options: [{ value: 'email', label: 'Email' }, { value: 'fax', label: 'Fax' }, { value: 'portal', label: 'Patient portal' }, { value: 'in_person', label: 'Picked up in person' }] },
    ]);

    // The method is required, and one outside the list is refused.
    expect(await r.act(a.id, 'mark_sent', {})).toMatchObject({ ok: false, error: 'invalid' });
    expect(await r.act(a.id, 'mark_sent', { method: 'carrier_pigeon' })).toMatchObject({ ok: false, error: 'invalid' });
    expect(getConversation(r.deps.db, a.id)?.status).toBe('open');

    const sent = await r.act(a.id, 'mark_sent', { method: 'fax' });
    expect(sent).toMatchObject({ ok: true, outcome: 'sent_fax', view: { resolved: true } });
    expect(getConversation(r.deps.db, a.id)?.status).toBe('resolved');
    expect(listEvents(r.deps.db, a.id).filter((e) => e.type === 'exception').map((e) => e.detail.outcome)).toEqual(['raised', 'sent_fax', 'sent_fax']);
    if (!sent.ok) throw new Error('unreachable');
    expect(sent.view.checklist.find((l) => l.id === 'sent')).toMatchObject({ state: 'ok', detail: 'Sent by fax' });

    // Cancelled: no send is counted.
    const gone = await r.act(b.id, 'cancel', { why: 'duplicate' });
    expect(gone).toMatchObject({ ok: true, outcome: 'cancelled', view: { resolved: true } });
    if (!gone.ok) throw new Error('unreachable');
    expect(gone.view.checklist.find((l) => l.id === 'sent')).toMatchObject({ state: 'na' });
    expect(listEvents(r.deps.db, b.id).filter((e) => e.type === 'exception' && e.detail.action === undefined).map((e) => e.detail.outcome)).toEqual(['raised', 'cancelled']);
    expect(await r.act(c.id, 'cancel', { why: 'something else' })).toMatchObject({ ok: false, error: 'invalid' });
    expect(await r.act(c.id, 'cancel', {})).toMatchObject({ ok: false, error: 'invalid' });

    // Items closed, the rest still open; the scan does not raise a request that has a row again.
    await r.tick('2026-11-10', '05:10');
    expect(r.items().map((i) => i.status)).toEqual(['resolved', 'resolved', 'open']);
    expect(r.items()).toHaveLength(3);
  });

  it("the promise is the setting's business days", async () => {
    const r = await rig({ settings: { team_key: 'front_office', due_business_days: 4 } });
    r.request('rr_t030', 'records', 'patient');
    await r.tick('2026-11-10', '05:00');
    const item = r.items()[0] as ConversationRow;
    const want = addBusinessDays(at('2026-11-10', '05:00'), 4, getPracticeProfile(r.deps.db)).toISOString();
    expect(item.promise_kind).toBe('due');
    expect(item.promise_due_at).toBe(want);
    // Not FD-54's default of one business day.
    expect(item.promise_due_at).not.toBe(addBusinessDays(at('2026-11-10', '05:00'), 1, getPracticeProfile(r.deps.db)).toISOString());

  });
});
