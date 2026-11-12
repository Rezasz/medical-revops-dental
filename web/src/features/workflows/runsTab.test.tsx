import type { RunRow } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunsFilterBar, RunsList } from './RunsTab';

const row = (over: Partial<RunRow> = {}): RunRow => ({
  id: 7,
  patient_id: 'p7',
  conversation_id: 31,
  name: 'Riley Chen',
  step_id: 's2',
  step_label: null,
  state: 'active',
  next_due_at: '2026-11-12T17:00:00.000Z',
  next_action: 'Send a message',
  exit_reason: null,
  goal: null,
  goal_at: null,
  started_at: '2026-11-01T17:00:00.000Z',
  ended_at: null,
  ...over,
});
const list = (rows: RunRow[], o: { admin?: boolean; narrow?: boolean } = {}): string =>
  renderToStaticMarkup(<RunsList rows={rows} admin={o.admin ?? false} narrow={o.narrow ?? false} stepName={(r) => (r.step_id === 's2' ? 'SMS' : String(r.step_id))} busyId={null} onAction={() => undefined} />);

describe('the runs table', () => {
  it('reads the patient, step, next action, state, outcome and start, with the actions', () => {
    const html = list([row()]);
    for (const head of ['Patient', 'Step', 'Next', 'State', 'Outcome', 'Started']) expect(html).toContain(`>${head}<`);
    expect(html).toContain('href="/patients/p7"');
    expect(html).toContain('>Riley Chen<');
    // The conversation, as an icon link with a name for a screen reader.
    expect(html).toContain('href="/inbox/31"');
    expect(html).toContain('aria-label="Open the conversation with Riley Chen"');
    expect(html).toContain('>SMS<');
    expect(html).toContain('Send a message · Nov 12');
    expect(html).toContain('>Active<');
    expect(html).toContain('Nov 1');
    expect(html).toContain('>Pause<');
    expect(html).toContain('>Stop<');
  });

  it('only a run that reached its goal reads in the success colour; "Opted out" and "Ran out of steps" are not successes', () => {
    const ended = { next_due_at: null, next_action: 'None', ended_at: '2026-11-09T18:00:00.000Z' };
    const goal = { exit_reason: 'booked', goal: 'booked', goal_at: '2026-11-09T18:00:00.000Z', ...ended } as const;
    const optedOut = { exit_reason: 'opted_out', ...ended } as const;
    const exhausted = { exit_reason: 'exhausted', ...ended } as const;
    const outcomeOf = (html: string, tag: 'td' | 'p'): string => new RegExp(`<${tag} class="([^"]*outcome[^"]*)"`).exec(html)?.[1] ?? '';
    for (const narrow of [false, true]) {
      const tag = narrow ? 'p' : 'td';
      expect(outcomeOf(list([row({ state: 'exited', ...goal })], { narrow }), tag), 'goal').toMatch(/__outcome--goal/);
      expect(outcomeOf(list([row({ state: 'exited', ...optedOut })], { narrow }), tag), 'opted out').not.toMatch(/--goal/);
      expect(outcomeOf(list([row({ state: 'completed', ...exhausted })], { narrow }), tag), 'ran out').not.toMatch(/--goal/);
    }
  });

  it('a patient name is text, never HTML', () => {
    const html = list([row({ name: '<img src=x onerror=alert(1)> Riley' })]);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; Riley');
  });

  it('an exited or completed row shows how it ended and when; a booked one carries the goal date', () => {
    const booked = list([row({ state: 'exited', exit_reason: 'booked', goal: 'booked', goal_at: '2026-11-09T18:00:00.000Z', ended_at: '2026-11-09T18:00:00.000Z', next_due_at: null, next_action: 'None' })]);
    expect(booked).toContain('Booked · Nov 9');
    expect(booked).toContain('Ended Nov 9');
    const done = list([row({ state: 'completed', exit_reason: 'exhausted', ended_at: '2026-11-10T17:00:00.000Z', next_due_at: null, next_action: 'None' })]);
    expect(done).toContain('Ran out of steps');
    expect(done).toContain('Ended Nov 10');
    // A run still going has neither.
    expect(list([row()])).not.toContain('Ended');
    // A patient-less row (a conversation subject) has no patient link, and no thread link without a conversation.
    expect(list([row({ patient_id: null })])).not.toContain('href="/patients/');
    expect(list([row({ conversation_id: null })])).not.toContain('href="/inbox/');
  });

  it('actions follow the state and the role: staff never see Resume, a finished run has none', () => {
    const labels = (html: string): string[] => [...html.matchAll(/class="btn[^"]*"[^>]*>([A-Za-z]+)</g)].map((m) => m[1] as string);
    expect(labels(list([row({ state: 'active' })], { admin: false }))).toEqual(['Pause', 'Stop']);
    expect(labels(list([row({ state: 'paused', next_action: 'Paused', next_due_at: null })], { admin: false }))).toEqual(['Stop']);
    expect(labels(list([row({ state: 'paused', next_action: 'Paused', next_due_at: null })], { admin: true }))).toEqual(['Resume', 'Stop']);
    for (const state of ['exited', 'completed'] as const) expect(labels(list([row({ state })], { admin: true })), state).toEqual([]);
  });
});

describe('the runs as cards on a phone', () => {
  it('the same rows and actions as cards, with no table', () => {
    const html = list([row(), row({ id: 8, state: 'paused', name: 'Casey Nguyen', next_action: 'Paused', next_due_at: null })], { narrow: true, admin: true });
    expect(html).toContain('wf-runcards');
    expect(html).not.toContain('<table');
    expect(html.match(/wf-runcard"/g)?.length).toBe(2);
    expect(html).toContain('Riley Chen');
    expect(html).toContain('>Resume<');
    expect(html).toContain('>Pause<');
    expect(list([row({ state: 'paused' })], { narrow: true, admin: false })).not.toContain('Resume');
  });
});

describe('the filters', () => {
  const bar = (f: Parameters<typeof RunsFilterBar>[0]['filters']): string => renderToStaticMarkup(<RunsFilterBar filters={f} steps={[{ id: 's1', label: 's1 · SMS' }, { id: 's2', label: 's2 · Email' }]} onChange={() => undefined} />);

  it('four state chips with the current one pressed, and a step Select with every step', () => {
    const html = bar({ state: 'paused', step: 's2' });
    for (const label of ['Active', 'Paused', 'Exited', 'Completed']) expect(html).toContain(`>${label}<`);
    expect(html).toMatch(/aria-pressed="true">Paused</);
    expect(html).toContain('Every step');
    expect(html).toContain('s2 · Email');
    expect(html).toMatch(/<option value="s2" selected="">/);
  });

  it('the exit-reason Select shows only for Exited', () => {
    expect(bar({ state: 'exited' })).toContain('How they left');
    expect(bar({ state: 'exited', exit: 'opted_out' })).toMatch(/<option value="opted_out" selected="">Opted out</);
    for (const state of ['active', 'paused', 'completed'] as const) expect(bar({ state }), state).not.toContain('How they left');
  });
});
