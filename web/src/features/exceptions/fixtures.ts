// Typed sample data for the exception tests and nothing else: an invented check (`frobnicate`), so nothing here can
// lean on a real check's names, and invented patients. The shapes are FD-54's contract types.

import type { ActionField, ChecklistLine, ExceptionActionInfo, ExceptionLive, ExceptionView, WorkflowDetail, WorkflowSummary } from '@contracts';
import type { ExceptionCalls } from './api';

export const NOW = new Date('2026-11-12T17:00:00.000Z');

/** Every ActionField type, with the options and defaults each one can carry. */
export const ANNOTATE_FIELDS: ActionField[] = [
  { name: 'note', label: 'Note', type: 'text', min: 3, max: 200, draft_action: 'compose' },
  { name: 'other', label: 'Other note', type: 'text', max: 50 },
  { name: 'tone', label: 'Tone', type: 'enum', options: [{ value: 'plain', label: 'Plain' }, { value: 'warm', label: 'Warm' }, { value: 'brisk', label: 'Brisk' }], default: 'warm' },
  { name: 'queue', label: 'Queue', type: 'enum', options: ['a', 'b', 'c', 'd', 'e'].map((v) => ({ value: v, label: `Queue ${v}` })) },
  { name: 'tags', label: 'Tags', type: 'multi', options: [{ value: 'x', label: 'Ex' }, { value: 'y', label: 'Why' }], default: ['y'] },
  { name: 'due', label: 'Follow up on', type: 'date', default: '2026-11-20' },
];

export const TWIDDLE: ExceptionActionInfo = { name: 'twiddle', label: 'Twiddle it', primary: true, confirm: null, fields: [] };
export const POLISH: ExceptionActionInfo = { name: 'polish', label: 'Polish it', primary: false, confirm: 'Polish this for good?', fields: [] };
export const ANNOTATE: ExceptionActionInfo = { name: 'annotate', label: 'Annotate', primary: false, confirm: null, fields: ANNOTATE_FIELDS };
export const SIGN: ExceptionActionInfo = { name: 'sign', label: 'Sign off', primary: false, confirm: 'Sign this off?', fields: [{ name: 'why', label: 'Why', type: 'text', min: 1 }] };

export const LINES: ChecklistLine[] = [
  { id: 'l_ok', label: 'Gizmo present', state: 'ok', detail: null },
  { id: 'l_todo', label: 'Widget calibrated', state: 'todo', detail: 'Not looked at yet' },
  { id: 'l_bad', label: 'Doohickey aligned', state: 'failed', detail: 'Off by 3 mm <b>bold</b>' },
];

export const FROB_VIEW: ExceptionView = {
  conversation_id: 7,
  check: 'frobnicate',
  check_label: 'Frobnicate',
  ref: 'thing:9',
  state: 'wonky',
  state_label: 'Needs a look',
  reason: 'Doohickey is crooked',
  patient_id: 'p_t001',
  patient_name: 'Zephyra Quill',
  visit: { appointment_id: 'a_t1', label: 'Thu 8:00 AM', start: '2026-11-19T15:00:00.000Z' },
  checklist: LINES,
  facts: [{ label: 'Gadget', value: 'Model <i>Q</i>' }, { label: 'Serial', value: 'Z-100' }],
  actions: [POLISH, TWIDDLE, ANNOTATE],
  promise: { due_at: '2026-11-12T19:00:00.000Z', state: 'on_track', business_minutes_left: 120 },
  last_checked_at: '2026-11-12T16:00:00.000Z',
  resolved: false,
};

export const FROB_RESOLVED: ExceptionView = { ...FROB_VIEW, state: 'done', state_label: 'Polished', actions: [], promise: null, resolved: true };

type Run = ExceptionCalls['run'];
/** What a fake `calls` saw, and what each call answers: set `answers.run` to a function of (name, body). */
export function fakeCalls(over: { get?: ExceptionCalls['get']; list?: ExceptionCalls['list']; run?: Run } = {}): { calls: ExceptionCalls; seen: { run: { id: number; name: string; body: Parameters<Run>[2] }[]; get: number[]; list: unknown[] } } {
  const seen = { run: [] as { id: number; name: string; body: Parameters<Run>[2] }[], get: [] as number[], list: [] as unknown[] };
  const calls: ExceptionCalls = {
    get: async (id) => {
      seen.get.push(id);
      return over.get ? over.get(id) : FROB_VIEW;
    },
    list: async (q) => {
      seen.list.push(q);
      return over.list ? over.list(q) : { items: [], total: 0, next: null };
    },
    run: async (id, name, body) => {
      seen.run.push({ id, name, body });
      if (!over.run) throw new Error('unexpected run');
      return over.run(id, name, body);
    },
  };
  return { calls, seen };
}

export const FROB_LIVE: ExceptionLive = {
  at: '2026-11-12T17:00:00.000Z',
  check: 'frobnicate',
  schedule: 'Every 20 minutes while the office is open',
  connected: true,
  last_run_at: '2026-11-12T16:40:00.000Z',
  last_error_class: null,
  next_run_at: '2026-11-12T17:00:00.000Z',
  checked_7d: 40,
  failed_7d: 6,
  open: 4,
  at_risk: 2,
  cleared_7d: 5,
  by_reason: { crooked: 4, missing: 2 },
  by_outcome: { twiddled: 3, polished_ok: 2 },
  actions: [{ name: 'twiddle', label: 'Twiddle it' }, { name: 'polish', label: 'Polish it' }],
  lines: [
    { id: 'l_ok', label: 'Gizmo present', how: 'Looks the gizmo up in the registry', failing_open: 0 },
    { id: 'l_bad', label: 'Doohickey aligned', how: 'Compares the doohickey with its mount', failing_open: 4 },
    { id: 'l_todo', label: 'Widget calibrated', how: 'Reads the last calibration date', failing_open: 1 },
  ],
};

export const FROB_SUMMARY: WorkflowSummary = {
  key: 'frobnicate',
  name: 'Frobnication check',
  description: 'Every gizmo is checked before it is used.',
  pattern: 'exception',
  kind: null,
  status: 'on',
  seeded: true,
  banner: null,
  version: 1,
  audience_label: null,
  steps: 0,
  results_7d: { sent: 0, replied: 0, booked: 0, goals: 0 },
  goal: null,
  cadence: null,
  waiting_on_person: 0,
  active_runs: 0,
  updated_at: '2026-11-10T10:00:00.000Z',
  updated_by: null,
  figures: [{ value: '4', label: 'open' }, { value: '5', label: 'cleared this week' }, { value: '6 of 40', label: 'failed' }],
};

/** The detail of a pattern-3 workflow: spreading it keeps the settings that belong to it. */
export const FROB_DETAIL: Exclude<WorkflowDetail, { pattern: 'cadence' }> = {
  ...FROB_SUMMARY,
  pattern: 'exception',
  teams: [{ key: 'ops_team', name: 'Ops' }],
  fields: [],
  settings: { team_key: 'ops_team' },
  params: [],
};
