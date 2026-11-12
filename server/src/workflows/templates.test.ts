import { afterEach, describe, expect, it } from 'vitest';
import { testAudience, testCadence, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { CadenceStep, SettingsIssue } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { checkCadenceSettings, SettingsError, stepBody } from './templates.js';

let t: TmpDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

const aud = testAudience({ fields: ['due_date'] });
const BLAND = 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.';
const sms = (id: string, day: number, template: string, over: Partial<CadenceStep> = {}): CadenceStep =>
  ({ id, timing: { day }, kind: 'message', channel: 'sms', template, ...over }) as CadenceStep;

function issuesOf(raw: unknown): SettingsIssue[] {
  try {
    checkCadenceSettings(t!.db, raw, [aud]);
  } catch (err) {
    if (err instanceof SettingsError) return err.issues;
    throw err;
  }
  return [];
}

describe('cadence templates', () => {
  it('unknown placeholders, a template without STOP and over-long texts are refused', () => {
    t = tmpDb();
    createTeam(t.db, { key: 'front_office', name: 'Front office' });
    // The bland template, an audience field and every shared field pass.
    expect(issuesOf(testCadence({ steps: [sms('s1', 0, `${BLAND} {due_date} {practice_phone} {human_name}`)] }))).toEqual([]);
    const issues = issuesOf(
      testCadence({
        steps: [
          sms('s1', 0, 'Hi {first_name}, your {balance} is due. Reply STOP to opt out.'),
          sms('s2', 3, 'Hi {{first_name}}, it is time. Reply STOP to opt out.'),
          sms('s3', 5, 'Hi {first_name}, it is time for your cleaning.', { template_es: 'Hola {first_name}. Responde BAJA.' }),
          sms('s4', 7, `${BLAND} ${'x'.repeat(480)}`),
          sms('s5', 9, BLAND, { channel: 'email', subject: 'y'.repeat(121) }),
          { id: 's6', timing: { day: 11 }, kind: 'task', team_key: 'no_such_team', title: 'Call them' },
          sms('s7', 13, BLAND, { kind: 'assistant', scenario_key: 'no_such_scenario' } as Partial<CadenceStep>),
        ],
      }),
    );
    expect(issues).toEqual([
      { path: 'steps.0.template', code: 'unknown_placeholder', field: 'balance' },
      { path: 'steps.1.template', code: 'unknown_placeholder', field: 'first_name' },
      { path: 'steps.2.template', code: 'stop_line_required' },
      { path: 'steps.2.template_es', code: 'stop_line_required' },
      { path: 'steps.3.template', code: 'too_long' },
      { path: 'steps.4.subject', code: 'too_long' },
      { path: 'steps.5.team_key', code: 'unknown_team' },
      { path: 'steps.6.scenario_key', code: 'unknown_scenario' },
    ]);
    // Offsets must strictly increase, and a date audience takes day steps.
    expect(issuesOf(testCadence({ steps: [sms('s1', 3, BLAND), sms('s2', 3, BLAND), { ...sms('s3', 5, BLAND), timing: { hours: 2 } }] }))).toEqual([
      { path: 'steps.1.timing', code: 'offsets_order' },
      { path: 'steps.2.timing', code: 'invalid' },
    ]);
  });

  it('an amount, a diagnosis or I’m {human_name} is refused with its card', () => {
    t = tmpDb();
    const issues = issuesOf(
      testCadence({
        steps: [sms('s1', 0, 'A crown is $1,200. Reply STOP to opt out.'), sms('s2', 3, 'You have an infection. Reply STOP to opt out.'), sms('s3', 5, "I'm {human_name}. Reply STOP to opt out.")],
      }),
    );
    expect(issues.map((i) => [i.path, i.code])).toEqual([
      ['steps.0.template', 'template_flagged'],
      ['steps.1.template', 'template_flagged'],
      ['steps.2.template', 'template_flagged'],
    ]);
    expect(issues[0]?.card).toBe('money');
    for (const i of issues) expect(i.card).toEqual(expect.any(String));
  });

  it('a brace left once the allowed placeholders are removed is refused: { first_name }, {first_name, first_name}, {{first_name}}, {First_Name}', () => {
    t = tmpDb();
    const tail = 'it is time for your cleaning. Reply to book, or STOP to opt out.';
    const issues = issuesOf(
      testCadence({
        steps: [
          sms('s1', 0, `Hi { first_name }, ${tail}`),
          sms('s2', 1, `Hi {first_name, ${tail}`),
          sms('s3', 2, `Hi first_name}, ${tail}`),
          sms('s4', 3, `Hi {{first_name}}, ${tail}`),
          sms('s5', 4, `Hi {First_Name}, ${tail}`),
          sms('s6', 5, BLAND),
          sms('s7', 6, BLAND, { channel: 'email', subject: 'Your visit at {practice_name' }),
        ],
      }),
    );
    expect(issues.map((i) => [i.path, i.code])).toEqual([
      ['steps.0.template', 'unknown_placeholder'],
      ['steps.1.template', 'unknown_placeholder'],
      ['steps.2.template', 'unknown_placeholder'],
      ['steps.3.template', 'unknown_placeholder'],
      ['steps.4.template', 'unknown_placeholder'],
      ['steps.6.subject', 'unknown_placeholder'],
    ]);
  });

  it('Spanish patients get template_es when set', () => {
    const step = sms('s1', 0, BLAND, { template_es: 'Hola {first_name}, es hora de su limpieza en {practice_name}. Responda STOP para no recibir más.' });
    const values = { first_name: 'Alex', practice_name: 'Test Dental' };
    expect(stepBody(step, 'es', values)).toBe('Hola Alex, es hora de su limpieza en Test Dental. Responda STOP para no recibir más.');
    expect(stepBody(step, 'en', values)).toBe('Hi Alex, it is time for your cleaning at Test Dental. Reply to book, or STOP to opt out.');
    expect(stepBody(sms('s1', 0, BLAND), 'es', values)).toBe('Hi Alex, it is time for your cleaning at Test Dental. Reply to book, or STOP to opt out.');
  });
});
