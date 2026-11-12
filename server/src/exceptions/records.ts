// Records requests (FD-57, spec §6.5, §6.12): a records request the app made in Dentrix (FD-29's `create_records_request`,
// run once staff approved the assistant's draft) becomes a Front Office item until a person marks the records sent. The
// app sends nothing itself. The scan reads the `records_request` events FD-29 writes; it calls no connector, so the
// check has no roles.

import { z } from 'zod';
import type { ChecklistLine, ExceptionView, ParamField } from '../contracts.js';
import { setExplicitPromise } from '../conversations/promises.js';
import { listTeams } from '../conversations/teams.js';
import { parseJson, type Db } from '../db/core.js';
import { addBusinessDays } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import type { WorkflowSeed } from '../workflows/types.js';
import { getCheck, getRunState, raiseException, saveRunState, upsertCheck } from './store.js';
import type { Actor, CheckRow, ExceptionActionDef, ExceptionCheck, RunCounts } from './types.js';

const KEY = 'records_requests';
const ENGINE_ACTOR: Actor = { kind: 'workflow', key: KEY };
/** Events read in one run: the next run goes on from the cursor. */
const MAX_PER_RUN = 100;

export const recordsSettings = z.strictObject({
  // An existing team's key: checked where the db is at hand (the engine at a tick, params), as a schema holds no db.
  team_key: z.string().trim().min(1).max(48),
  due_business_days: z.number().int().min(1).max(30).default(2),
});
export type RecordsSettings = z.infer<typeof recordsSettings>;

export const RECORDS_SEED: WorkflowSeed = {
  key: KEY,
  name: 'Records requests',
  description: 'A records request made in Dentrix waits here until someone marks the records sent.',
  pattern: 'exception',
  kind: null,
  settings: { team_key: 'front_office', due_business_days: 2 },
  on_in_atlantic: true,
  banner: null,
};

const WHAT = { xrays: 'X-rays', records: 'Records', both: 'Records and x-rays' } as const;
type What = keyof typeof WHAT;
const isWhat = (v: unknown): v is What => typeof v === 'string' && Object.hasOwn(WHAT, v);

const METHODS = [
  { value: 'email', label: 'Email', sent: 'Sent by email' },
  { value: 'fax', label: 'Fax', sent: 'Sent by fax' },
  { value: 'portal', label: 'Patient portal', sent: 'Sent through the patient portal' },
  { value: 'in_person', label: 'Picked up in person', sent: 'Picked up in person' },
] as const;
const CANCEL_WHY = [
  { value: 'withdrew', label: 'Patient withdrew' },
  { value: 'duplicate', label: 'Duplicate' },
  { value: 'other', label: 'Other' },
] as const;

const LINES = [
  { id: 'identity', label: 'Identity confirmed', how: "The request was made after the patient's last name and date of birth were confirmed, or staff approved it." },
  { id: 'recipient', label: 'Recipient confirmed', how: 'A request to another office names the office in the conversation; staff confirm where to send.' },
  { id: 'documents', label: 'Documents chosen', how: 'The request names x-rays, records, or both.' },
  { id: 'sent', label: 'Records sent', how: 'A person sends the records outside the app and marks them sent.' },
] as const;

// ───────────── the scan ─────────────

interface EventRaw {
  id: number;
  conversation_id: number;
  detail: string;
}

const REQUEST_ID = /^[A-Za-z0-9_.:-]{1,64}$/;

/** Raises the item for one event unless its request already holds a row. True when an item was raised. */
function handle(db: Db, wf: { settings: RecordsSettings }, ev: EventRaw, now: Date): boolean {
  const d = parseJson<Record<string, unknown>>(ev.detail, {});
  const requestId = d.request_id;
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) || !isWhat(d.what) || (d.to !== 'patient' && d.to !== 'office')) return false;
  const ref = `rr:${requestId}`;
  return db
    .transaction(() => {
      if (getCheck(db, KEY, ref)) return false;
      const patientId = (db.prepare('SELECT patient_id FROM conversations WHERE id = ?').pluck().get(ev.conversation_id) as string | null | undefined) ?? null;
      // The id of the thread the request came from, so the item can link back to it.
      const row = upsertCheck(db, {
        check_key: KEY,
        ref,
        patient_id: patientId,
        state: 'to_send',
        checked_at: now.toISOString(),
        data: { conversation_id: ev.conversation_id, what: d.what, to: d.to, line: d.to === 'office' ? 'recipient' : 'sent' },
      });
      const title = `Send records · ${WHAT[d.what as What]} · ${d.to === 'patient' ? 'to the patient' : 'to another office'}`;
      const item = raiseException(db, recordsCheck, row, { title, team_key: wf.settings.team_key, visitStart: null }, ENGINE_ACTOR, now);
      // raiseException set FD-54's one-business-day default; the setting's days replace it.
      setExplicitPromise(db, item.id, { kind: 'due', due_at: addBusinessDays(now, wf.settings.due_business_days, getPracticeProfile(db)).toISOString() }, ENGINE_ACTOR);
      return true;
    })
    .immediate();
}

async function run(deps: { db: Db }, wf: { settings: RecordsSettings }, job: string, now: Date): Promise<RunCounts> {
  const db = deps.db;
  // The cursor is the last event id handled, kept in this job's run state.
  const cursor = getRunState(db, KEY, job)?.cursor ?? 0;
  const events = db.prepare("SELECT id, conversation_id, detail FROM conversation_events WHERE type = 'records_request' AND id > ? ORDER BY id LIMIT ?").all(cursor, MAX_PER_RUN) as EventRaw[];
  const counts: RunCounts = { checked: events.length, failed: 0, cleared: 0, more: false };
  for (const ev of events) {
    if (handle(db, wf, ev, now)) counts.failed += 1;
    // After each event, so a run cut short by an error goes on from the next one.
    saveRunState(db, KEY, job, { cursor: ev.id });
  }
  return counts;
}

// ───────────── the card ─────────────

const dataOf = (row: CheckRow): { what: What | null; to: 'patient' | 'office' | null; conversation: number | null; outcome: string | null } => ({
  what: isWhat(row.data.what) ? row.data.what : null,
  to: row.data.to === 'patient' || row.data.to === 'office' ? row.data.to : null,
  conversation: typeof row.data.conversation_id === 'number' ? row.data.conversation_id : null,
  outcome: typeof row.data.outcome === 'string' ? row.data.outcome : null,
});

function checklistOf(row: CheckRow): ChecklistLine[] {
  const d = dataOf(row);
  const sent = d.outcome !== null && d.outcome.startsWith('sent_') ? METHODS.find((m) => `sent_${m.value}` === d.outcome) : undefined;
  const cancelled = d.outcome === 'cancelled';
  const line = (id: (typeof LINES)[number]['id'], state: ChecklistLine['state'], detail: string | null): ChecklistLine => ({ id, label: (LINES.find((l) => l.id === id) as (typeof LINES)[number]).label, state, detail });
  const recipient: ChecklistLine =
    d.to === 'patient'
      ? line('recipient', 'ok', 'The patient')
      : cancelled
        ? line('recipient', 'na', null)
        : sent
          ? line('recipient', 'ok', 'Another office')
          : line('recipient', 'todo', 'Confirm where to send — named in the conversation');
  return [
    line('identity', 'ok', 'Checked before the request: last name and date of birth, or a staff approval'),
    recipient,
    line('documents', 'ok', d.what ? WHAT[d.what] : null),
    sent ? line('sent', 'ok', sent.sent) : cancelled ? line('sent', 'na', null) : line('sent', 'todo', null),
  ];
}

async function view(_deps: unknown, row: CheckRow): Promise<Pick<ExceptionView, 'checklist' | 'facts' | 'state_label'>> {
  const d = dataOf(row);
  // A path the card links; the facts carry no name.
  const facts = d.conversation === null ? [] : [{ label: 'Conversation', value: `/inbox/${d.conversation}` }];
  return { checklist: checklistOf(row), facts, state_label: row.state === 'to_send' ? 'To send' : 'Closed' };
}

// ───────────── the actions ─────────────

const methodValues = METHODS.map((m) => m.value) as [string, ...string[]];
const whyValues = CANCEL_WHY.map((w) => w.value) as [string, ...string[]];

/** Records the outcome in the row's data (a code) so the resolved card can say how it closed; the runner then clears the item. */
function noteOutcome(db: Db, row: CheckRow, outcome: string): void {
  upsertCheck(db, { check_key: row.check_key, ref: row.ref, patient_id: row.patient_id, state: row.state, data: { ...row.data, outcome } });
}

export const markSent: ExceptionActionDef = {
  name: 'mark_sent',
  label: 'Mark sent',
  checks: [KEY],
  primary: true,
  confirm: 'Mark these records sent?',
  input: z.strictObject({ method: z.enum(methodValues) }),
  when: (row) => row.state === 'to_send',
  async fields() {
    return [{ name: 'method', label: 'How were they sent?', type: 'enum', options: METHODS.map((m) => ({ value: m.value, label: m.label })) }];
  },
  async run(ctx, input) {
    const outcome = `sent_${input.method}`;
    if (!ctx.dryRun) noteOutcome(ctx.deps.db, ctx.row, outcome);
    return { outcome, resolve: true, preview: [{ label: 'The item', value: 'Closes as sent' }] };
  },
};

export const cancelRecords: ExceptionActionDef = {
  name: 'cancel',
  label: 'Cancel request',
  checks: [KEY],
  primary: false,
  confirm: null,
  input: z.strictObject({ why: z.enum(whyValues) }),
  when: (row) => row.state === 'to_send',
  async fields() {
    return [{ name: 'why', label: 'Why?', type: 'enum', options: CANCEL_WHY.map((w) => ({ value: w.value, label: w.label })) }];
  },
  async run(ctx) {
    if (!ctx.dryRun) noteOutcome(ctx.deps.db, ctx.row, 'cancelled');
    return { outcome: 'cancelled', resolve: true, preview: [{ label: 'The item', value: 'Closes with nothing sent' }] };
  },
};

// ───────────── the check ─────────────

export const recordsCheck: ExceptionCheck<RecordsSettings> = {
  key: KEY,
  ops_type: 'exc_records',
  label: 'Records requests',
  requests: true,
  roles: [],
  settings: recordsSettings,
  params(db): readonly ParamField[] {
    return [
      { name: 'team_key', label: 'Team that sends records', type: 'enum', options: listTeams(db).map((t) => ({ value: t.key, label: t.name })), default: 'front_office' },
      { name: 'due_business_days', label: 'Send records within', type: 'int', min: 1, max: 30, unit: 'days', default: 2 },
    ];
  },
  schedule: () => [{ job: 'scan', kind: 'every', every_minutes: 5 }],
  lines: LINES,
  run: (deps, wf, job, now) => run(deps, wf, job, now),
  view,
};
