// Unsigned clinical notes (FD-57, spec §6.5): each night Dentrix's list of incomplete notes becomes one Clinical item per
// note, and the item closes once Dentrix no longer lists it. The app never signs a note (FD-17: signing is a mocks-only
// action); "Mark signed in Dentrix" only asks Dentrix again. Demo 2's "unsigned note" is the 05:00 run of this check.

import { z } from 'zod';
import { type ChecklistLine, type ExceptionView, type ParamField } from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { LocalTime } from '../integrations/contracts/pms.js';
import type { IncompleteNote } from '../integrations/contracts/pms.js';
import { realNowMs } from '../lib/clock.js';
import { weekdayOf } from '../lib/time.js';
import type { WorkflowSeed } from '../workflows/types.js';
import { shortDate } from './labels.js';
import { clearException, getCheck, raiseException, upsertCheck } from './store.js';
import { ConnectorUnavailable, type Actor, type CheckRow, type ExceptionActionDef, type ExceptionCheck, type RunCounts } from './types.js';

const KEY = 'unsigned_notes';
const ENGINE_ACTOR: Actor = { kind: 'workflow', key: KEY };
/** Notes raised in one nightly run; a longer list continues on the next tick. */
const MAX_PER_RUN = 100;
const FOLLOW_MINUTES = 30;

export const unsignedNotesSettings = z.strictObject({
  // An existing team's key: checked where the db is at hand (the engine at a tick, params), as a schema holds no db.
  team_key: z.string().trim().min(1).max(48),
  at: LocalTime.default('05:00'),
});
export type UnsignedNotesSettings = z.infer<typeof unsignedNotesSettings>;

export const UNSIGNED_NOTES_SEED: WorkflowSeed = {
  key: KEY,
  name: 'Unsigned clinical notes',
  description: "Each night, notes Dentrix lists as incomplete become Clinical items. They close once Dentrix no longer lists them; the app never signs.",
  pattern: 'exception',
  kind: null,
  settings: { team_key: 'clinical', at: '05:00' },
  on_in_atlantic: true,
  banner: null,
};

const LINES = [
  { id: 'listed', label: 'Dentrix lists the note', how: 'Dentrix still lists the note as unsigned or as missing its procedure note. The item closes when it no longer does.' },
  { id: 'visit', label: 'The visit', how: 'The visit the note belongs to, and the provider who saw the patient.' },
] as const;

const STILL_LISTED = 'Dentrix still lists this note as unsigned. Sign it in Dentrix, then try again.';
const noteId = (ref: string): string => ref.slice('note:'.length);

/** 'Mon, Nov 9' from 2026-11-09. */
const dayLabel = (date: string): string => {
  const w = weekdayOf(date);
  return `${w.charAt(0).toUpperCase()}${w.slice(1)}, ${shortDate(date)}`;
};

const providerName = (db: Db, id: unknown): string | null =>
  typeof id === 'string' ? ((db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck().get(id) as string | undefined) ?? null) : null;

// ───────────── the scan and the follow ─────────────

function raise(db: Db, wf: { settings: UnsignedNotesSettings }, n: IncompleteNote, now: Date): void {
  db.transaction(() => {
    const row = upsertCheck(db, {
      check_key: KEY,
      ref: `note:${n.id}`,
      patient_id: n.patient_id,
      appointment_id: n.appointment_id,
      state: 'unsigned',
      checked_at: now.toISOString(),
      // Ids and codes: the provider's name is read from the mirror when the card is shown.
      data: { provider_id: n.provider_id, missing: n.missing, date: n.date, line: 'listed' },
    });
    const what = n.missing === 'signature' ? 'Note not signed' : 'Procedure note missing';
    // The visit's date and the provider, never the patient.
    const title = `${what} · ${providerName(db, n.provider_id) ?? 'a provider'} · ${dayLabel(n.date)}`;
    // FD-54's default promise: one business day.
    raiseException(db, unsignedNotesCheck, row, { title, team_key: wf.settings.team_key, visitStart: null }, ENGINE_ACTOR, now);
  }).immediate();
}

/**
 * Scan (nightly) and follow (every 30 minutes while the office is open) read the same list. Both clear the items whose
 * note Dentrix no longer lists; only the scan raises, so a note written during the day waits for the night.
 */
async function run(deps: AppDeps, wf: { settings: UnsignedNotesSettings }, job: string, now: Date, budget: { deadlineMs: number }, signal: AbortSignal): Promise<RunCounts> {
  const counts: RunCounts = { checked: 0, failed: 0, cleared: 0, more: false };
  const pms = deps.connectors.forRole('pms');
  // Without the connector nothing can be told: open items stay as they are.
  if (!pms) return counts;
  const res = await pms.call('list_incomplete_notes', {}, signal);
  if (!res.ok) throw new ConnectorUnavailable(res.code);
  const listed = new Map(res.value.notes.map((n) => [n.id, n]));

  const open = deps.db.prepare("SELECT * FROM exception_checks WHERE check_key = ? AND state = 'unsigned'").all(KEY) as (Omit<CheckRow, 'data'> & { data: string })[];
  for (const raw of open) {
    if (listed.has(noteId(raw.ref))) continue;
    clearException(deps.db, { ...raw, data: JSON.parse(raw.data) as Record<string, unknown> }, 'signed_in_dentrix', ENGINE_ACTOR);
    counts.cleared += 1;
  }
  if (job !== 'scan') {
    counts.checked = open.length;
    return counts;
  }
  counts.checked = listed.size;
  const todo = [...listed.values()].filter((n) => getCheck(deps.db, KEY, `note:${n.id}`) === null);
  for (const n of todo.slice(0, MAX_PER_RUN)) {
    if (signal.aborted || realNowMs() >= budget.deadlineMs) {
      counts.more = true;
      break;
    }
    raise(deps.db, wf, n, now);
    counts.failed += 1;
  }
  counts.more = counts.more || todo.length > MAX_PER_RUN;
  return counts;
}

// ───────────── the card ─────────────

function checklistOf(db: Db, row: CheckRow): ChecklistLine[] {
  const open = row.state === 'unsigned';
  const date = typeof row.data.date === 'string' ? row.data.date : null;
  const provider = providerName(db, row.data.provider_id) ?? 'a provider';
  const detail = row.data.listed === 'still_listed' ? STILL_LISTED : row.data.missing === 'procedure_note' ? 'Dentrix lists this note as missing its procedure note' : 'Dentrix lists this note as unsigned';
  return [
    { id: 'listed', label: LINES[0].label, state: open ? 'failed' : 'ok', detail: open ? detail : null },
    { id: 'visit', label: LINES[1].label, state: 'ok', detail: date ? `Completed ${dayLabel(date)} with ${provider}` : null },
  ];
}

async function view(deps: AppDeps, row: CheckRow): Promise<Pick<ExceptionView, 'checklist' | 'facts' | 'state_label'>> {
  const facts: { label: string; value: string }[] = [];
  const name = providerName(deps.db, row.data.provider_id);
  if (name) facts.push({ label: 'Provider', value: name });
  if (typeof row.data.date === 'string') facts.push({ label: 'Visit date', value: dayLabel(row.data.date) });
  return { checklist: checklistOf(deps.db, row), facts, state_label: row.state === 'unsigned' ? 'Needs signing' : 'Closed' };
}

// ───────────── the action ─────────────

export const markSigned: ExceptionActionDef = {
  name: 'mark_signed',
  label: 'Mark signed in Dentrix',
  checks: [KEY],
  primary: true,
  confirm: null,
  input: z.strictObject({}),
  when: (row) => row.state === 'unsigned',
  async run(ctx) {
    const pms = ctx.deps.connectors.forRole('pms');
    if (!pms) throw new ConnectorUnavailable('missing');
    const providerId = ctx.row.data.provider_id;
    const res = await pms.call('list_incomplete_notes', typeof providerId === 'string' ? { provider_id: providerId } : {}, ctx.signal);
    if (!res.ok) throw new ConnectorUnavailable(res.code);
    if (!res.value.notes.some((n) => n.id === noteId(ctx.row.ref))) {
      return { outcome: 'signed', resolve: true, preview: [{ label: 'Dentrix', value: 'No longer lists this note' }] };
    }
    // A refusal that keeps the item goes through the checklist: the code is kept, and `view` words it.
    if (!ctx.dryRun) upsertCheck(ctx.deps.db, { check_key: KEY, ref: ctx.row.ref, patient_id: ctx.row.patient_id, state: ctx.row.state, data: { ...ctx.row.data, listed: 'still_listed' } });
    return { outcome: 'still_listed', resolve: false, preview: [{ label: 'Dentrix', value: 'Still lists this note as unsigned' }] };
  },
};

// ───────────── the check ─────────────

const TIMES = Array.from({ length: 48 }, (_, i) => {
  const t = `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 === 0 ? '00' : '30'}`;
  return { value: t, label: t };
});

export const unsignedNotesCheck: ExceptionCheck<UnsignedNotesSettings> = {
  key: KEY,
  ops_type: 'exc_unsigned_note',
  label: 'Unsigned clinical notes',
  roles: ['pms'],
  settings: unsignedNotesSettings,
  params(db): readonly ParamField[] {
    return [
      { name: 'team_key', label: 'Team that signs notes', type: 'enum', options: listTeams(db).map((t) => ({ value: t.key, label: t.name })), default: 'clinical' },
      { name: 'at', label: 'Look for unsigned notes at', type: 'enum', options: TIMES, default: '05:00' },
    ];
  },
  schedule: (s) => [
    { job: 'scan', kind: 'nightly', at: s.at },
    { job: 'follow', kind: 'open_hours', every_minutes: FOLLOW_MINUTES },
  ],
  lines: LINES,
  run,
  view,
};

