import type { DemoHistoryView, DemoResetView } from '@contracts';
import { describe, expect, it } from 'vitest';
import { canReset, demoTimeLine, generateRefusal, historyChoice, historyLine, maintenanceText, resetBody, resetFailure, resetSteps, startRefusal, stepLabel } from './reset-model';

const RESETTING: DemoResetView = { state: 'running', step: 'sync', history: true, started_at: '2026-11-14T08:00:00.000Z', finished_at: null, cleared: null, error_code: null };
const NONE_HISTORY: DemoHistoryView = { state: 'none', seed: null, days: null, from: null, to: null, done_through: null, counts: {}, generated_at: null, error_class: null };

describe('the demo reset card and dialog', () => {
  it('the button enables only on RESET; step labels; maintenance text', () => {
    // The button: the word RESET and nothing else (the server trims the confirmation, so the field does too; case counts)
    expect(canReset('RESET')).toBe(true);
    expect(canReset('  RESET ')).toBe(true);
    for (const typed of ['', 'reset', 'Reset', 'RESE', 'RESET!', 'RESET RESET', 'R E S E T']) expect(canReset(typed)).toBe(false);

    // One label per step, in the run's order, and a dash for no step
    expect(
      (['pausing', 'clearing', 'mocks', 'sync', 'seeding', 'resuming', 'history', 'done'] as const).map((s) => stepLabel(s)),
    ).toEqual([
      'Pausing the app',
      'Clearing demo activity',
      'Resetting the demo systems',
      'Syncing the practice data',
      'Restoring the team and the site',
      'Starting the app again',
      'Writing demo history',
      'Done',
    ]);
    expect(stepLabel(null)).toBe('Starting');

    // The maintenance screen names the step the reset is at, and says what happens next
    expect(maintenanceText(RESETTING)).toEqual({
      title: 'The demo is being reset',
      detail: 'Syncing the practice data. This page reloads when the app is back.',
    });
    expect(maintenanceText({ ...RESETTING, step: 'pausing' }).detail).toBe('Pausing the app. This page reloads when the app is back.');
    // Before the first poll answers, and after a restart that left no reset running
    expect(maintenanceText(null).detail).toBe('Waiting for the reset to report. This page reloads when the app is back.');
    expect(maintenanceText({ ...RESETTING, state: 'none', step: null }).detail).toBe('Waiting for the reset to report. This page reloads when the app is back.');

    // A failed reset says which part failed, never an error's text
    expect(resetFailure('busy')).toBe('The app did not go quiet in time, so nothing was cleared. Try again in a minute.');
    expect(resetFailure('mocks_unreachable')).toBe('The demo systems did not answer. The practice data was cleared; run the reset again.');
    expect(resetFailure('sync_failed')).toBe('The practice data could not be synced from the demo systems. Run the reset again.');
    expect(resetFailure('history_failed')).toBe('The reset finished, but the demo history could not be written.');
    expect(resetFailure('internal')).toBe('The reset stopped on an error. Run it again.');
    expect(resetFailure(null)).toBe('The reset stopped on an error. Run it again.');
  });

  it('the history checkbox starts on only when the history may run; the body always carries history', () => {
    // On when the history may run, or has run (a reset clears it, so it may run again)
    expect(historyChoice({ ok: true })).toEqual({ checked: true, disabled: false, reason: null });
    expect(historyChoice({ ok: false, reason: 'generated' })).toEqual({ checked: true, disabled: false, reason: null });
    // Off and locked, with the reason in words
    expect(historyChoice({ ok: false, reason: 'disabled' })).toEqual({ checked: false, disabled: true, reason: 'This install has demo history turned off.' });
    expect(historyChoice({ ok: false, reason: 'no_pms' })).toEqual({ checked: false, disabled: true, reason: 'No practice system is connected to read patients from.' });
    expect(historyChoice({ ok: false, reason: 'mirror_empty' })).toEqual({ checked: false, disabled: true, reason: 'There are no patients synced yet to write history for.' });
    // Until it is known, nothing is promised
    expect(historyChoice(null)).toEqual({ checked: false, disabled: true, reason: null });

    // The body is never without `history`: false for an off or locked box, so a DEMO_HISTORY=off install never sees the server's default of true
    expect(resetBody(' RESET', true)).toEqual({ confirm: ' RESET', history: true });
    expect(resetBody('RESET', false)).toEqual({ confirm: 'RESET', history: false });
    expect(Object.keys(resetBody('RESET', false)).sort()).toEqual(['confirm', 'history']);
    expect(resetBody('RESET', historyChoice({ ok: false, reason: 'disabled' }).checked)).toEqual({ confirm: 'RESET', history: false });
  });

  it('the history line: its window and its conversations, or why there is none', () => {
    expect(historyLine(NONE_HISTORY)).toBe('No demo history yet');
    expect(
      historyLine({ ...NONE_HISTORY, state: 'done', days: 91, from: '2026-08-15', to: '2026-11-13', counts: { conversations: 1470, calls: 120 } }),
    ).toBe('91 days of demo history, Aug 15 – Nov 13 · 1,470 conversations');
    // A window without a conversations count is still a window
    expect(historyLine({ ...NONE_HISTORY, state: 'done', days: 28, from: '2026-10-17', to: '2026-11-13', counts: {} })).toBe('28 days of demo history, Oct 17 – Nov 13');
    expect(historyLine({ ...NONE_HISTORY, state: 'done', days: 28, from: '2026-10-17', to: '2026-11-13', counts: { conversations: 1 } })).toBe(
      '28 days of demo history, Oct 17 – Nov 13 · 1 conversation',
    );
    // Mid-run: where it has got to
    expect(historyLine({ ...NONE_HISTORY, state: 'running', days: 91, from: '2026-08-15', to: '2026-11-13', done_through: '2026-09-01', counts: { conversations: 300 } })).toBe(
      'Writing demo history, through Sep 1 of Nov 13',
    );
    expect(historyLine({ ...NONE_HISTORY, state: 'interrupted', days: 91, from: '2026-08-15', to: '2026-11-13' })).toBe('Demo history stopped part-way');
    expect(historyLine({ ...NONE_HISTORY, state: 'failed' })).toBe('Demo history could not be written');
  });

  it('a refused start says why, in words; a code it does not know says nothing, so the caller shows the server\'s', () => {
    expect(startRefusal('not_fictional')).toBe('This install holds real data, so it cannot be reset.');
    expect(startRefusal('reset_running')).toBe('A reset is already running.');
    expect(startRefusal('night_running')).toBe('A night is playing. Try again when it finishes.');
    expect(startRefusal('history_running')).toBe('Demo history is being written. Try again when it finishes.');
    expect(startRefusal('admin_only')).toBe('Only a staff admin can reset the demo.');
    expect(startRefusal('forbidden')).toBe('Only a staff admin can reset the demo.');
    expect(startRefusal('confirm_mismatch')).toBe('Type RESET exactly as shown.');
    expect(startRefusal('resetting')).toBe('A reset is already running.');
    expect(startRefusal('something_else')).toBeNull();
  });

  it('the demo time line reads real time, or how far ahead it is', () => {
    expect([0, 3 * 3600_000, 86_400_000, (2 * 24 + 3) * 3600_000].map(demoTimeLine)).toEqual([
      'Demo time is real time',
      'Demo time is 3h ahead',
      'Demo time is 1d ahead',
      'Demo time is 2d 3h ahead',
    ]);
  });

  it('a refused Generate says why, in words; a code it does not know says nothing, so the caller shows the server\'s', () => {
    expect(generateRefusal('forbidden')).toBe('Only a staff admin can write the history.');
    expect(generateRefusal('admin_only')).toBe('Only a staff admin can write the history.');
    expect(generateRefusal('running')).toBe('Demo history is already being written.');
    expect(generateRefusal('generated')).toBe('The demo history is already written. Reset the demo to write it again.');
    expect(generateRefusal('reset_running')).toBe('A reset is running. Try again when it finishes.');
    expect(generateRefusal('night_running')).toBe('A night is playing. Try again when it finishes.');
    expect(generateRefusal('not_fictional')).toBe('This install holds real data, so no history is written.');
    expect(generateRefusal('disabled')).toBe('This install has demo history turned off.');
    expect(generateRefusal('no_pms')).toBe('No practice system is connected to read patients from.');
    expect(generateRefusal('mirror_empty')).toBe('There are no patients synced yet to write history for.');
    expect(generateRefusal('something_else')).toBeNull();
  });

  it('the step list marks the steps before, at and after the current one, with history only when it runs', () => {
    const LABELS = ['Pausing the app', 'Clearing demo activity', 'Resetting the demo systems', 'Syncing the practice data', 'Restoring the team and the site', 'Starting the app again', 'Writing demo history'];
    const STEPS = ['pausing', 'clearing', 'mocks', 'sync', 'seeding', 'resuming', 'history'];
    const rows = (view: DemoResetView) => resetSteps(view).map((r) => [r.step, r.mark, r.label]);

    // At the sync step: three done, one current, three still to come
    expect(rows(RESETTING)).toEqual(STEPS.map((step, i) => [step, ['done', 'done', 'done', 'current', 'todo', 'todo', 'todo'][i], LABELS[i]]));
    // A reset without history has six rows and no history row
    expect(rows({ ...RESETTING, history: false })).toEqual(STEPS.slice(0, 6).map((step, i) => [step, ['done', 'done', 'done', 'current', 'todo', 'todo'][i], LABELS[i]]));
    // Before the first step is reported, nothing is done and nothing is current
    expect(resetSteps({ ...RESETTING, step: null }).map((r) => r.mark)).toEqual(Array(7).fill('todo'));
    // At the history step: six done, the history current
    expect(resetSteps({ ...RESETTING, step: 'history' }).map((r) => r.mark)).toEqual(['done', 'done', 'done', 'done', 'done', 'done', 'current']);
    // Done: all done
    expect(resetSteps({ ...RESETTING, state: 'done', step: 'done' }).map((r) => r.mark)).toEqual(Array(7).fill('done'));
    expect(resetSteps({ ...RESETTING, state: 'done', step: 'done', history: false }).map((r) => r.mark)).toEqual(Array(6).fill('done'));
  });
});
