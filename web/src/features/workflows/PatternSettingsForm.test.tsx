import type { WorkflowDetail } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import { DETAIL } from '../daily-reports/fixtures';
import { issuesToErrors, PatternSettingsFormView, type FormViewProps } from './PatternSettingsForm';
import { PHONE_NOTICE } from './SettingsTab';

type Pattern34 = Exclude<WorkflowDetail, { pattern: 'cadence' }>;
const wf = DETAIL as Pattern34;

const view = (over: Partial<FormViewProps> = {}): string =>
  renderToStaticMarkup(
    <PatternSettingsFormView
      workflow={wf}
      mode="edit"
      draft={wf.settings}
      errors={{}}
      notice={null}
      error={null}
      dirty={false}
      busy={false}
      diagram={<div data-testid="diagram" />}
      onChange={() => undefined}
      onSave={() => undefined}
      onDiscard={() => undefined}
      {...over}
    />,
  );

/** Every control in the markup: the selects, the chips and the buttons that save. */
const controls = (html: string): string[] => html.match(/<(select|button|input)\b[^>]*>/g) ?? [];

describe('the pattern settings form', () => {
  it('an admin on a computer gets enabled controls: a select per enum, a chip per day, and Save', () => {
    const html = view({ dirty: true });
    const all = controls(html);
    expect(html.match(/<select\b/g)).toHaveLength(3); // team, time, push
    expect(html.match(/aria-pressed/g)).toHaveLength(6); // a chip per weekday
    expect(all.length).toBeGreaterThan(9);
    for (const c of all) expect(c, c).not.toContain('disabled');
    expect(html).toContain('>Save<');
    expect(html).not.toContain('Only an admin can change');
    for (const label of ['Team that reads it', 'Prepared at', 'Days', 'Push notification']) expect(html).toContain(label);
    // Nothing to save yet: Save waits for a change.
    expect(view()).toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Save/);
  });

  it('staff get the same form with every control disabled, a notice, and no Save', () => {
    const html = view({ mode: 'readonly' });
    const all = controls(html);
    expect(all).toHaveLength(9); // three selects and six day chips, no Save
    for (const c of all) expect(c, c).toContain('disabled');
    expect(html).toContain('Only an admin can change these settings.');
    expect(html).not.toContain('>Save<');
    expect(html).toContain('data-testid="diagram"');
  });

  it('on a phone: the settings as read-only rows, and the notice to use a computer', () => {
    const html = view({ mode: 'phone' });
    expect(html).toContain(PHONE_NOTICE);
    expect(controls(html)).toEqual([]);
    for (const text of ['Team that reads it', 'Front Office', 'Prepared at', '07:00', 'Mon, Tue, Wed, Thu, Fri', 'Push notification', 'On']) expect(html).toContain(text);
  });

  it('a refused save shows each issue under the field its path names', () => {
    const html = view({ dirty: true, errors: { team_key: ['That team no longer exists.'], at: ['Pick a time from the list.'] } });
    const at = (s: string): number => html.indexOf(s);
    expect(at('Team that reads it')).toBeLessThan(at('That team no longer exists.'));
    expect(at('That team no longer exists.')).toBeLessThan(at('Prepared at'));
    expect(at('Prepared at')).toBeLessThan(at('Pick a time from the list.'));
    expect(at('Pick a time from the list.')).toBeLessThan(at('>Days<'));
    // A message that is not about a field reads at the top.
    expect(view({ error: 'Something went wrong.' })).toContain('Something went wrong.');
  });

  it('a saved notice reads as one', () => {
    expect(view({ notice: 'Saved.' })).toContain('Saved.');
  });
});

describe('the issues of a refused save', () => {
  it('an invalid_settings body becomes a sentence per field; anything else is none', () => {
    const body = { error: 'invalid_settings', issues: [{ path: 'team_key', code: 'unknown_team' }, { path: 'at', code: 'invalid' }, { path: 'days', code: 'out_of_range' }, { path: 'extra', code: 'invalid' }] };
    const out = issuesToErrors(new ApiError(400, 'invalid_settings', undefined, body), ['team_key', 'at', 'days', 'push']);
    expect(out.errors).toEqual({ team_key: ['That team no longer exists.'], at: ['Pick a time from the list.'], days: ['That is not allowed.'] });
    // A path the form has no field for is not lost: it reads at the top.
    expect(out.general).toEqual(['Not a valid value.']);
    expect(issuesToErrors(new ApiError(500, 'boom', undefined, null), ['team_key'])).toEqual({ errors: {}, general: [] });
    expect(issuesToErrors(new Error('x'), ['team_key'])).toEqual({ errors: {}, general: [] });
  });
});
