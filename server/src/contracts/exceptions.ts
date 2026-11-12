// The exception queue's API (FD-54, spec §6.5 pattern 3): what an operations item of a code-defined check shows, and the
// one-click actions a person takes on it. FD-51, FD-55, FD-56, FD-57 and FD-60 add checks and read these shapes.

import type { IsoTime } from './common.js';

export type LineState = 'ok' | 'failed' | 'pending' | 'todo' | 'na';
export interface ChecklistLine {
  id: string;
  label: string;
  state: LineState;
  detail: string | null;
}
export interface ActionField {
  name: string;
  label: string;
  type: 'text' | 'enum' | 'multi' | 'date';
  min?: number;
  max?: number;
  options?: { value: string; label: string; hint?: string }[];
  default?: string | string[];
  draft_action?: string;
}
export interface ExceptionActionInfo {
  name: string;
  label: string;
  primary: boolean;
  confirm: string | null;
  fields: ActionField[];
}
export interface ItemPromise {
  due_at: IsoTime;
  state: 'on_track' | 'at_risk' | 'breached';
  business_minutes_left: number | null;
}
export interface ExceptionView {
  conversation_id: number;
  check: string;
  check_label: string;
  ref: string;
  state: string;
  state_label: string;
  reason: string | null;
  patient_id: string | null;
  patient_name: string | null;
  visit: { appointment_id: string; label: string; start: IsoTime } | null;
  checklist: ChecklistLine[];
  facts: { label: string; value: string }[];
  actions: ExceptionActionInfo[];
  promise: ItemPromise | null;
  last_checked_at: IsoTime | null;
  resolved: boolean;
}
export interface ExceptionSummary {
  conversation_id: number;
  check: string;
  check_label: string;
  reason: string;
  patient_name: string | null;
  visit_label: string | null;
  promise: ItemPromise | null;
  created_at: IsoTime;
  /** only when it takes no input (Today's one click) */
  primary: Omit<ExceptionActionInfo, 'fields'> | null;
}
export type ExceptionErrorCode = 'not_found' | 'state' | 'invalid' | 'unavailable' | 'conflict' | 'still_listed' | 'busy';
export type ExceptionActionResult =
  | { ok: true; outcome: string; dry_run: boolean; preview: { label: string; value: string }[] | null; fill: Record<string, string> | null; view: ExceptionView }
  | { ok: false; error: ExceptionErrorCode; message: string };
export interface ExceptionLive {
  at: IsoTime;
  check: string;
  schedule: string;
  connected: boolean;
  last_run_at: IsoTime | null;
  last_error_class: string | null;
  next_run_at: IsoTime | null;
  checked_7d: number;
  failed_7d: number;
  open: number;
  /** open items whose reply-time promise is at risk or already missed */
  at_risk: number;
  cleared_7d: number;
  by_reason: Record<string, number>;
  by_outcome: Record<string, number>;
  lines: { id: string; label: string; how: string; failing_open: number }[];
  /** the check's actions, in `EXCEPTION_ACTIONS` order */
  actions: { name: string; label: string }[];
}
export interface ExceptionsApi {
  'GET /api/exceptions': {
    query: { check?: string; state?: 'open' | 'resolved'; before?: string };
    res: { items: ExceptionSummary[]; total: number; next: string | null };
  };
  'GET /api/exceptions/:id': { params: { id: string }; res: { exception: ExceptionView } };
  'POST /api/exceptions/:id/actions/:name': {
    params: { id: string; name: string };
    body: { input?: Record<string, unknown>; dry_run?: boolean };
    res: ExceptionActionResult;
  };
  /** "Check now", admin */
  'POST /api/exceptions/checks/:key/run': { params: { key: string }; res: { ok: true } };
}

export const EXCEPTIONS_ROUTES = [
  'GET /api/exceptions',
  'GET /api/exceptions/:id',
  'POST /api/exceptions/:id/actions/:name',
  'POST /api/exceptions/checks/:key/run',
] as const satisfies readonly (keyof ExceptionsApi)[];
