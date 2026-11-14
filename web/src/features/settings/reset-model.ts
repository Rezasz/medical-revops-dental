// The demo reset's card and dialog (FD-87): the pure parts. What the button needs, what each step is called, what the
// maintenance screen says, whether the history box is on, and the body the dialog sends.

import type { DemoHistoryView, DemoResetView, HistoryBlock, ResetError, ResetStep } from '@contracts';
import { duration } from '../../lib/format';
import { noteDate } from '../demo/model';

/** The word the dialog asks for. The server compares the trimmed text with the same word. */
const CONFIRM_WORD = 'RESET';

/** The button enables only on the word itself (case counts); the server trims, so the field does too. */
export function canReset(typed: string): boolean {
  return typed.trim() === CONFIRM_WORD;
}

const STEP_LABELS: Record<ResetStep, string> = {
  pausing: 'Pausing the app',
  clearing: 'Clearing demo activity',
  mocks: 'Resetting the demo systems',
  sync: 'Syncing the practice data',
  seeding: 'Restoring the team and the site',
  resuming: 'Starting the app again',
  history: 'Writing demo history',
  done: 'Done',
};

/** A step as a phrase; null is the moment before the run reports its first step. */
export function stepLabel(step: ResetStep | null): string {
  return step === null ? 'Starting' : STEP_LABELS[step];
}

/** The maintenance screen: what is happening and what it will do when it is over. */
export function maintenanceText(view: DemoResetView | null): { title: string; detail: string } {
  const reloads = 'This page reloads when the app is back.';
  const detail = view !== null && view.state === 'running' && view.step !== null ? `${stepLabel(view.step)}. ${reloads}` : `Waiting for the reset to report. ${reloads}`;
  return { title: 'The demo is being reset', detail };
}

const FAILURES: Record<ResetError, string> = {
  busy: 'The app did not go quiet in time, so nothing was cleared. Try again in a minute.',
  mocks_unreachable: 'The demo systems did not answer. The practice data was cleared; run the reset again.',
  sync_failed: 'The practice data could not be synced from the demo systems. Run the reset again.',
  history_failed: 'The reset finished, but the demo history could not be written.',
  internal: 'The reset stopped on an error. Run it again.',
};

/** What a failed reset says: its part, never an error's text. */
export function resetFailure(code: ResetError | null): string {
  return FAILURES[code ?? 'internal'];
}

const HISTORY_REASONS: Partial<Record<HistoryBlock, string>> = {
  disabled: 'This install has demo history turned off.',
  no_pms: 'No practice system is connected to read patients from.',
  mirror_empty: 'There are no patients synced yet to write history for.',
};

/**
 * The dialog's checkbox. It starts on when the history may run after the reset: the server says it may (`ok`), or says it
 * already has (`generated`, which the reset clears). Any other block leaves it off and locked, with its reason when it has one.
 */
export function historyChoice(available: { ok: true } | { ok: false; reason: HistoryBlock } | null): { checked: boolean; disabled: boolean; reason: string | null } {
  if (available === null) return { checked: false, disabled: true, reason: null };
  if (available.ok || available.reason === 'generated') return { checked: true, disabled: false, reason: null };
  return { checked: false, disabled: true, reason: HISTORY_REASONS[available.reason] ?? null };
}

/**
 * The POST's body: always `{ confirm, history }`. A body without `history` means true to the server, which on an install with
 * the history turned off would end the reset `failed`, so the dialog states it every time.
 */
export function resetBody(confirm: string, history: boolean): { confirm: string; history: boolean } {
  return { confirm, history };
}

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The card's line about the history: its window and its conversations, or where a run is, or that there is none. */
export function historyLine(h: DemoHistoryView): string {
  if (h.state === 'none') return 'No demo history yet';
  if (h.state === 'failed') return 'Demo history could not be written';
  if (h.state === 'interrupted') return 'Demo history stopped part-way';
  if (h.state === 'running') {
    return h.done_through !== null && h.to !== null ? `Writing demo history, through ${noteDate(h.done_through)} of ${noteDate(h.to)}` : 'Writing demo history';
  }
  if (h.from === null || h.to === null || h.days === null) return 'Demo history';
  const window = `${plural(h.days, 'day', 'days')} of demo history, ${noteDate(h.from)} – ${noteDate(h.to)}`;
  const conversations = h.counts['conversations'];
  return conversations === undefined ? window : `${window} · ${plural(conversations, 'conversation', 'conversations')}`;
}

const REFUSALS: Record<string, string> = {
  not_fictional: 'This install holds real data, so it cannot be reset.',
  reset_running: 'A reset is already running.',
  resetting: 'A reset is already running.',
  night_running: 'A night is playing. Try again when it finishes.',
  history_running: 'Demo history is being written. Try again when it finishes.',
  admin_only: 'Only a staff admin can reset the demo.',
  forbidden: 'Only a staff admin can reset the demo.',
  confirm_mismatch: 'Type RESET exactly as shown.',
};

/** Why the server refused a start, in words; null for a code this does not know (the caller shows the server's own message). */
export function startRefusal(code: string): string | null {
  return REFUSALS[code] ?? null;
}

/** The card's line about demo time: real time, or how far ahead it runs (`duration()` words, as "2d 3h"). */
export function demoTimeLine(offsetMs: number): string {
  return offsetMs === 0 ? 'Demo time is real time' : `Demo time is ${duration(offsetMs / 1000)} ahead`;
}

const GENERATE_REFUSALS: Record<string, string> = {
  forbidden: 'Only a staff admin can write the history.',
  admin_only: 'Only a staff admin can write the history.',
  running: 'Demo history is already being written.',
  generated: 'The demo history is already written. Reset the demo to write it again.',
  reset_running: 'A reset is running. Try again when it finishes.',
  night_running: 'A night is playing. Try again when it finishes.',
  not_fictional: 'This install holds real data, so no history is written.',
  ...HISTORY_REASONS,
};

/** Why Generate was refused, in words; null for a code this does not know (the caller shows the server's own message). */
export function generateRefusal(code: string): string | null {
  return GENERATE_REFUSALS[code] ?? null;
}

/** One row of the step list: the step, its words and where the run is relative to it. */
export interface ResetStepRow {
  step: ResetStep;
  label: string;
  mark: 'done' | 'current' | 'todo';
}

const RUN_ORDER: ResetStep[] = ['pausing', 'clearing', 'mocks', 'sync', 'seeding', 'resuming', 'history', 'done'];

/** The run's steps as a list: the six that always run, then the history only when this reset writes one. */
export function resetSteps(view: DemoResetView): ResetStepRow[] {
  // Against the whole order, `done` last: a step is done before the run's step, current at it, to come after it
  const at = view.step === null ? -1 : RUN_ORDER.indexOf(view.step);
  return RUN_ORDER.slice(0, view.history ? 7 : 6).map((step, i) => ({
    step,
    label: stepLabel(step),
    mark: i < at ? 'done' : i === at ? 'current' : 'todo',
  }));
}
