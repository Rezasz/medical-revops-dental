import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, tmpDb, type TmpDb } from '../../../test/helpers.js';
import { detectOutbound } from '../../assistant/guardrails/detect.js';
import { seedAtlanticSetup } from '../../seed/atlanticSetup.js';
import type { CadenceSettings } from '../../contracts.js';
import { CAPS_SETTING, getWorkflow, listWorkflows, saveSettings, seedWorkflows } from '../store.js';
import { checkCadenceSettings, practiceValues } from '../templates.js';
import { AUDIENCES } from '../audiences.js';
import { WORKFLOW_SEEDS } from '../seeds.js';
import { TREATMENT_SEED } from './treatment.js';

let restore: (() => void) | null = null;
let t: TmpDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

/** A migrated database with the Atlantic install's teams and scenarios, which the seed's task and assistant steps name. */
function atlanticDb(): TmpDb['db'] {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  t = tmpDb();
  seedAtlanticSetup(t.db);
  return t.db;
}

const STOP_EN = 'Reply STOP to opt out.';
const STOP_ES = 'Responda STOP para no recibir más mensajes.';

// The contract's table, typed out once more here: what each step is and says, word for word.
const TABLE = [
  { id: 's1', day: 2, kind: 'message', channel: 'sms', label: undefined, subject: undefined, text: "Hi {first_name}, it's {practice_name}, checking in after your visit. If you have questions about the treatment we talked about, just reply here. Reply STOP to opt out." },
  { id: 's2', day: 7, kind: 'assistant', channel: 'sms', label: undefined, subject: undefined, text: 'Hi {first_name}, would you like us to find a time for your treatment? Reply with a day that suits you and we\'ll book it. Reply STOP to opt out.' },
  { id: 's3', day: 14, kind: 'assistant', channel: 'sms', label: 'Objection question', subject: undefined, text: "Hi {first_name}, is anything holding you back from scheduling: timing, cost, insurance, or questions for the doctor? Reply and we'll help. Reply STOP to opt out." },
  { id: 's4', day: 30, kind: 'message', channel: 'preferred', label: undefined, subject: 'Your treatment at {practice_name}', text: 'Hi {first_name}, a reminder from {practice_name}: your treatment is still waiting to be scheduled. Reply here or call {practice_phone}. Reply STOP to opt out.' },
  { id: 's5', day: 60, kind: 'message', channel: 'preferred', label: 'Reactivation', subject: undefined, text: "Hi {first_name}, we're here whenever you're ready to continue your treatment. Reply to book or ask anything. Reply STOP to opt out." },
] as const;

const settingsOf = (): CadenceSettings => TREATMENT_SEED.settings as CadenceSettings;

describe('the Treatment follow-up seed', () => {
  it('days 2, 7, 14, 30, 60, then a Front Office task; every text passes the engine\'s checks; on under atlantic', () => {
    expect(TREATMENT_SEED).toMatchObject({
      key: 'treatment_followup',
      name: 'Treatment follow-up',
      description: 'Treatment presented but not scheduled, priority A first',
      pattern: 'cadence',
      kind: 'treatment',
      on_in_atlantic: true,
      banner: null,
    });
    const s = settingsOf();
    expect(s.audience).toEqual({ key: 'treatment_unscheduled', params: {} });
    // A reply starts the quiet period instead of ending the run: `replied` is not an exit.
    expect(s.exit_on).toEqual(['treatment_scheduled']);
    expect(s.on_exhausted).toEqual({ team_key: 'front_office', title: 'Treatment follow-up: no reply after 60 days' });
    expect(s.daily_cap).toBe(50);
    expect(s.steps.map((x) => x.id)).toEqual(TABLE.map((x) => x.id));
    s.steps.forEach((step, i) => {
      const want = TABLE[i]!;
      expect(step.kind, want.id).toBe(want.kind);
      // Every step is at 10:00 practice time, on its day from the plan's date.
      expect(step.timing, want.id).toEqual({ day: want.day, at: '10:00' });
      expect(step.label, want.id).toBe(want.label);
      if (step.kind === 'task' || step.kind === 'call') throw new Error(`${want.id} is a ${step.kind}: the seed has only messages and assistant steps`);
      expect(step.template, want.id).toBe(want.text);
      expect(step.channel, want.id).toBe(want.channel);
      expect(step.subject, want.id).toBe(want.subject);
      if (step.kind === 'assistant') expect(step.scenario_key, want.id).toBe('treatment_followup');
    });

    const db = atlanticDb();
    // The whole check: placeholders, STOP, lengths, the outbound guardrails over sample values, scenario and team keys.
    expect(() => checkCadenceSettings(db, TREATMENT_SEED.settings, AUDIENCES)).not.toThrow();
    // The engine's own audience is the one this seed names.
    expect(AUDIENCES.map((a) => a.key)).toContain('treatment_unscheduled');

    // Under the atlantic profile it is written on, once, and the gate's batch cap is its own daily cap.
    const log = captureLogger();
    expect(seedWorkflows(db, 'atlantic', [TREATMENT_SEED], { log: log.log })).toEqual({ written: ['treatment_followup'], skipped: [] });
    expect(log.lines().filter((l) => l.msg === 'workflow seed skipped')).toEqual([]);
    expect(listWorkflows(db).map((w) => [w.key, w.pattern, w.kind, w.status, w.version])).toEqual([['treatment_followup', 'cadence', 'treatment', 'on', 1]]);
    expect(listWorkflows(db)[0]?.settings).toEqual(TREATMENT_SEED.settings);
    expect(JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CAPS_SETTING) as string)).toMatchObject({ treatment_followup: 50 });

    // Under no profile it is written off; an edit is never written over.
    saveSettings(db, 'treatment_followup', { ...settingsOf(), daily_cap: 40 }, { kind: 'system' });
    expect(seedWorkflows(db, 'atlantic', [TREATMENT_SEED])).toEqual({ written: [], skipped: [] });
    expect(getWorkflow(db, 'treatment_followup')).toMatchObject({ version: 2, settings: { daily_cap: 40 } });
    t?.cleanup();
    t = tmpDb();
    seedAtlanticSetup(t.db);
    expect(seedWorkflows(t.db, 'none', [TREATMENT_SEED])).toEqual({ written: ['treatment_followup'], skipped: [] });
    expect(listWorkflows(t.db).map((w) => [w.key, w.status])).toEqual([['treatment_followup', 'off']]);
  });

  it('every text has a Spanish twin that says the same, passes the outbound checks filled, and names no treatment, provider or amount', () => {
    const db = atlanticDb();
    const values: Record<string, string> = { ...practiceValues(db), first_name: 'Quill' };
    const humanName = values.human_name as string;
    const fill = (text: string): string => text.replace(/\{([a-z_]+)\}/g, (_m, name: string) => values[name] ?? `{${name}}`);
    const fields = (text: string): string[] => [...text.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] as string).sort();
    const bodies = settingsOf().steps.flatMap((step) => (step.kind === 'message' || step.kind === 'assistant' ? [{ id: step.id, en: step.template, es: step.template_es }] : []));
    expect(bodies.map((b) => b.id)).toEqual(['s1', 's2', 's3', 's4', 's5']);
    for (const b of bodies) {
      expect(b.en.endsWith(STOP_EN), `${b.id} en`).toBe(true);
      expect(b.es, `${b.id} es`).toBeTypeOf('string');
      const es = b.es as string;
      expect(es.endsWith(STOP_ES), `${b.id} es`).toBe(true);
      expect(es, `${b.id} es`).not.toBe(b.en);
      expect(fields(es), `${b.id} fields`).toEqual(fields(b.en));
      expect(es.length, `${b.id} es length`).toBeLessThanOrEqual(480);
      for (const text of [b.en, es]) {
        // The outbound guardrails, over the text as a patient reads it.
        expect(detectOutbound(fill(text), { humanName }), `${b.id} ${text.slice(0, 12)}`).toEqual([]);
        // No treatment name, provider name, amount or diagnosis, in either language.
        expect(text, b.id).not.toMatch(/\d|\$|€|\bDr\b|crown|filling|implant|root canal|cavit|corona|empaste|caries|endodon|dentista/i);
      }
    }
    // The only subject is the English one: the step type has no Spanish subject.
    expect(settingsOf().steps.flatMap((x) => (x.kind === 'message' && x.subject ? [x.subject] : []))).toEqual(['Your treatment at {practice_name}']);
  });

  it('no seed key looks like a created workflow\'s key, and every seed key is unique', () => {
    // A created workflow's key is `<kind>_<n>` (store.ts keyFor): a seed key ending in `_<digits>` could be taken by one.
    for (const seed of WORKFLOW_SEEDS) expect(seed.key, seed.key).not.toMatch(/_\d+$/);
    expect(new Set(WORKFLOW_SEEDS.map((s) => s.key)).size).toBe(WORKFLOW_SEEDS.length);
    expect(WORKFLOW_SEEDS.map((s) => s.key)).toContain('treatment_followup');
  });
});
