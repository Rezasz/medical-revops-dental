import type { TestCase, TestSuiteView } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CaseEditor } from './CaseEditor';
import { SuiteDetail } from './SuiteDetail';

const noop = () => {};
const kase = (id: number, title: string): TestCase => ({
  id,
  title,
  channel: 'sms',
  patient: null,
  inputs: ['What are your hours?'],
  expect: {},
  suite_ids: [1],
  created_by: null,
  updated_at: '2026-11-10T17:00:00.000Z',
});
const CASES = [kase(1, 'Asks the hours'), kase(2, 'Asks about parking'), kase(3, 'Not in this suite')];
const suite = (case_ids: number[]): TestSuiteView => ({ id: 1, name: 'Front desk basics', lang: null, case_ids, latest_run: null });
const view = (s: TestSuiteView, admin: boolean): string =>
  renderToStaticMarkup(<SuiteDetail suite={s} suites={[s]} cases={CASES} options={null} admin={admin} onChanged={noop} />);

describe('the suite view', () => {
  it("lists the suite's cases in suite order, read only, under its heading and above the pass rate", () => {
    for (const admin of [true, false]) {
      const html = view(suite([2, 1]), admin);
      // Compare models is for admins alone.
      expect(html.includes('Compare models'), `${admin ? 'admin' : 'staff'} and the compare button`).toBe(admin);
      const at = (s: string) => html.indexOf(s);
      expect(at('>Cases<'), `${admin ? 'admin' : 'staff'} sees the label`).toBeGreaterThan(at('Front desk basics'));
      expect(at('Asks about parking')).toBeGreaterThan(at('>Cases<'));
      expect(at('Asks the hours')).toBeGreaterThan(at('Asks about parking'));
      expect(at('Pass rate per run')).toBeGreaterThan(at('Asks the hours'));
      expect(html).not.toContain('Not in this suite');
      expect(html).not.toContain('Move ');
      expect(html).not.toContain('Save suite');
    }
  });

  it('a suite with no cases says so', () => {
    expect(view(suite([]), true)).toContain('No cases in this suite yet.');
    expect(view(suite([1]), true)).not.toContain('No cases in this suite yet.');
  });

  it('a case the list does not hold still shows, by its number', () => {
    expect(view(suite([9]), false)).toContain('Case 9');
  });
});

describe('the case editor', () => {
  it('asks for the title, scenario, guardrail, the two action lists, the handoff team, then the amount switch', () => {
    const html = renderToStaticMarkup(<CaseEditor title="Asks the hours" expect={{}} options={null} onChange={noop} />);
    const order = ['Title', 'Scenario', 'Guardrail', 'Actions that must run', 'Actions that must not run', 'Handoff team', 'No amount in any reply'];
    const places = order.map((label) => html.indexOf(`>${label}<`));
    expect(places.every((p) => p !== -1), `all present: ${places.join(',')}`).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });
});
