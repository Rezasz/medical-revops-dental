import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, tmpDb, type TmpDb } from '../../../test/helpers.js';
import { seedAtlanticSetup } from '../../seed/atlanticSetup.js';
import type { CadenceSettings } from '../../contracts.js';
import { fillTemplate } from '../../lib/template.js';
import { AUDIENCES } from '../audiences.js';
import { WORKFLOW_SEEDS } from '../seeds.js';
import { CAPS_SETTING, getWorkflow, listWorkflows, seedWorkflows } from '../store.js';
import { checkCadenceSettings } from '../templates.js';
import type { WorkflowSeed } from '../types.js';
import { LEAD_FOLLOWUP_SEED, NO_SHOW_SEED, REACTIVATION_SEED } from './growth.js';

let restore: (() => void) | null = null;
let t: TmpDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

/** A migrated database with the Atlantic install's teams and scenarios, which the seeds' tasks and assistant steps name. */
function atlanticDb(): TmpDb['db'] {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  t = tmpDb();
  seedAtlanticSetup(t.db);
  return t.db;
}

const STOP_EN = 'Reply STOP to opt out.';
const STOP_ES = 'Responda STOP para no recibir más mensajes.';
const BANNER = 'Doctible already sends no-show follow-ups for Atlantic. Switch this on only if you stop using Doctible for them.';
const SEEDS = [REACTIVATION_SEED, NO_SHOW_SEED, LEAD_FOLLOWUP_SEED];

type Row = { id: string; timing: { day: number; at: string } | { hours: number }; kind: 'message' | 'assistant' | 'task'; channel?: string; scenario?: string; subject?: string; text?: string; team?: string };
const at10 = (day: number) => ({ day, at: '10:00' });

// The contract's tables, typed out once more here: what each step is and says, word for word.
const TABLES: { seed: WorkflowSeed; key: string; name: string; kind: string; audience: string; on: boolean; banner: string | null; cap: number; rows: Row[] }[] = [
  {
    seed: REACTIVATION_SEED,
    key: 'reactivation',
    name: 'Reactivation',
    kind: 'reactivation',
    audience: 'dormant',
    on: true,
    banner: null,
    cap: 25,
    rows: [
      { id: 's1', timing: at10(0), kind: 'message', channel: 'preferred', subject: 'We miss you at {practice_name}', text: "Hi {first_name}, it's been a while since we've seen you at {practice_name}, and we'd love to welcome you back. Reply here to book a visit, or call {practice_phone}. Reply STOP to opt out." },
      { id: 's2', timing: at10(14), kind: 'message', channel: 'preferred', subject: 'Time for a checkup?', text: "Hi {first_name}, it's {practice_name}. A checkup and cleaning is a good way to start again. Reply with a day that suits you and we'll find a time. Reply STOP to opt out." },
      { id: 's3', timing: at10(30), kind: 'assistant', channel: 'sms', scenario: 'recall_reply', text: 'Hi {first_name}, this is the {practice_name} virtual assistant. Can I find you a time for a checkup and cleaning? Reply STOP to opt out.' },
    ],
  },
  {
    seed: NO_SHOW_SEED,
    key: 'no_show_followup',
    name: 'No-show follow-up',
    kind: 'no_show',
    audience: 'no_show',
    on: false,
    banner: BANNER,
    cap: 50,
    rows: [
      { id: 's1', timing: at10(1), kind: 'message', channel: 'sms', text: "Hi {first_name}, we missed you at {practice_name}. No problem, things come up. Reply here and we'll find a new time. Reply STOP to opt out." },
      { id: 's2', timing: at10(3), kind: 'assistant', channel: 'sms', scenario: 'missed_visit', text: 'Hi {first_name}, would you like to rebook your visit? I can find you a time right here. Reply STOP to opt out.' },
      { id: 's3', timing: at10(7), kind: 'task', team: 'front_office', text: 'No-show: not rebooked after a week' },
    ],
  },
  {
    seed: LEAD_FOLLOWUP_SEED,
    key: 'speed_to_lead_followup',
    name: 'Speed-to-lead follow-up',
    kind: 'speed_to_lead',
    audience: 'lead_not_booked',
    on: true,
    banner: null,
    cap: 50,
    rows: [
      { id: 's1', timing: { hours: 24 }, kind: 'message', channel: 'preferred', subject: 'Your first visit at {practice_name}', text: 'Hi {first_name}, thanks for reaching out to {practice_name}! Would you like us to find a time for your first visit? Just reply. Reply STOP to opt out.' },
      { id: 's2', timing: { hours: 72 }, kind: 'assistant', channel: 'preferred', scenario: 'new_patient_intake', subject: 'Your first visit at {practice_name}', text: "Hi, it's the {practice_name} virtual assistant. I can book your first visit by text in a minute. Want me to find a time? Reply STOP to opt out." },
      { id: 's3', timing: { hours: 168 }, kind: 'task', team: 'front_office', text: 'New lead: not booked after a week' },
    ],
  },
];

const settingsOf = (s: WorkflowSeed): CadenceSettings => s.settings as CadenceSettings;

describe('the growth seeds', () => {
  it('under atlantic: reactivation and speed-to-lead on, no-show off with the Doctible banner', () => {
    const db = atlanticDb();
    const log = captureLogger();
    expect(seedWorkflows(db, 'atlantic', SEEDS, { log: log.log })).toEqual({ written: ['reactivation', 'no_show_followup', 'speed_to_lead_followup'], skipped: [] });
    expect(log.lines().filter((l) => l.msg === 'workflow seed skipped')).toEqual([]);
    const all = listWorkflows(db);
    expect(all.map((w) => [w.key, w.pattern, w.kind, w.status, w.version, w.name])).toEqual([
      ['reactivation', 'cadence', 'reactivation', 'on', 1, 'Reactivation'],
      ['no_show_followup', 'cadence', 'no_show', 'off', 1, 'No-show follow-up'],
      ['speed_to_lead_followup', 'cadence', 'speed_to_lead', 'on', 1, 'Speed-to-lead follow-up'],
    ]);
    // The banner rides on the workflow row: the Doctible warning on No-show follow-up, nothing on the others.
    expect(db.prepare('SELECT key, banner, seeded FROM workflows ORDER BY id').all()).toEqual([
      { key: 'reactivation', banner: null, seeded: 1 },
      { key: 'no_show_followup', banner: BANNER, seeded: 1 },
      { key: 'speed_to_lead_followup', banner: null, seeded: 1 },
    ]);
    // The gate's batch cap, kept by workflow key, is each cadence's own daily cap.
    expect(JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CAPS_SETTING) as string)).toMatchObject({ reactivation: 25, no_show_followup: 50, speed_to_lead_followup: 50 });
    for (const w of all) expect(w.settings).toEqual(SEEDS.find((s) => s.key === w.key)?.settings);

    // An edit stays: a second seed writes nothing, and a switch the admin made is theirs.
    db.prepare("UPDATE workflows SET status = 'on' WHERE key = 'no_show_followup'").run();
    expect(seedWorkflows(db, 'atlantic', SEEDS)).toEqual({ written: [], skipped: [] });
    expect(getWorkflow(db, 'no_show_followup')?.status).toBe('on');

    // Under another profile the same three are written, all off, the banner kept.
    t?.cleanup();
    t = tmpDb();
    seedAtlanticSetup(t.db);
    expect(seedWorkflows(t.db, 'none', SEEDS)).toEqual({ written: ['reactivation', 'no_show_followup', 'speed_to_lead_followup'], skipped: [] });
    expect(listWorkflows(t.db).map((w) => [w.key, w.status])).toEqual([
      ['reactivation', 'off'],
      ['no_show_followup', 'off'],
      ['speed_to_lead_followup', 'off'],
    ]);
    expect(t.db.prepare("SELECT banner FROM workflows WHERE key = 'no_show_followup'").pluck().get()).toBe(BANNER);
  });

  it('each seed follows the contract: its steps, timings, channels, scenarios, subjects, teams, exits and cap', () => {
    for (const w of TABLES) {
      expect(w.seed, w.key).toMatchObject({ key: w.key, name: w.name, pattern: 'cadence', kind: w.kind, on_in_atlantic: w.on, banner: w.banner });
      expect(w.seed.description.length, w.key).toBeGreaterThan(10);
      const s = settingsOf(w.seed);
      expect(s.audience, w.key).toEqual({ key: w.audience, params: {} });
      expect(s.exit_on, w.key).toEqual(['booked', 'replied']);
      // The last step is the end of each of these: nothing follows the day-7 task, and Reactivation's third message.
      expect(s.on_exhausted, w.key).toBeNull();
      expect(s.daily_cap, w.key).toBe(w.cap);
      expect(s.steps.map((x) => x.id), w.key).toEqual(w.rows.map((r) => r.id));
      s.steps.forEach((step, i) => {
        const want = w.rows[i] as Row;
        const id = `${w.key} ${want.id}`;
        expect(step.kind, id).toBe(want.kind);
        expect(step.timing, id).toEqual(want.timing);
        expect(step.label, id).toBeUndefined();
        if (step.kind === 'task') {
          expect(step.team_key, id).toBe(want.team);
          expect(step.title, id).toBe(want.text);
          expect(step.priority, id).toBeUndefined();
          return;
        }
        if (step.kind === 'call') throw new Error(`${id} is a call: none of these seeds has one`);
        expect(step.template, id).toBe(want.text);
        expect(step.channel, id).toBe(want.channel);
        expect(step.subject, id).toBe(want.subject);
        if (step.kind === 'assistant') expect(step.scenario_key, id).toBe(want.scenario);
      });
    }
  });

  it('every text passes the engine\'s checks', () => {
    const db = atlanticDb();
    const fields = (text: string): string[] => [...text.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] as string).sort();
    for (const seed of SEEDS) {
      // The whole check: placeholders, STOP, lengths, the outbound guardrails over sample values, scenario and team keys.
      expect(() => checkCadenceSettings(db, seed.settings, AUDIENCES), seed.key).not.toThrow();
      for (const step of settingsOf(seed).steps) {
        if (step.kind === 'task' || step.kind === 'call') continue;
        const id = `${seed.key} ${step.id}`;
        expect(step.template.endsWith(STOP_EN), `${id} en`).toBe(true);
        // The Spanish twin is there, ends with the Spanish STOP line, says the same with the same fields, and is not the English.
        expect(step.template_es, `${id} es`).toBeTypeOf('string');
        const es = step.template_es as string;
        expect(es.endsWith(STOP_ES), `${id} es`).toBe(true);
        expect(es, `${id} es`).not.toBe(step.template);
        expect(fields(es), `${id} fields`).toEqual(fields(step.template));
        expect(es.length, `${id} es length`).toBeLessThanOrEqual(480);
        // No treatment, provider, amount or diagnosis, in either language.
        for (const text of [step.template, es]) {
          expect(text, id).not.toMatch(/\d|\$|€|\bDr\b|crown|filling|implant|root canal|cavit|corona|empaste|caries|endodon|doctor|dentista/i);
        }
      }
    }
    // The only subjects are the English ones: the step type has no Spanish subject.
    const subjects = (s: WorkflowSeed): string[] => settingsOf(s).steps.flatMap((x) => ((x.kind === 'message' || x.kind === 'assistant') && x.subject ? [x.subject] : []));
    expect(subjects(REACTIVATION_SEED)).toEqual(['We miss you at {practice_name}', 'Time for a checkup?']);
    expect(subjects(NO_SHOW_SEED)).toEqual([]);
    expect(subjects(LEAD_FOLLOWUP_SEED)).toEqual(['Your first visit at {practice_name}', 'Your first visit at {practice_name}']);
  });

  it('a lead nobody has named reads "Hi," and not "Hi ,"', () => {
    const steps = settingsOf(LEAD_FOLLOWUP_SEED).steps;
    const values = { first_name: '', practice_name: 'Atlantic Dental' };
    const s1 = steps[0];
    const s2 = steps[1];
    expect([s1?.kind, s2?.kind]).toEqual(['message', 'assistant']);
    if (s1?.kind !== 'message' || s2?.kind !== 'assistant') return;
    expect(fillTemplate(s1.template, values)).toBe('Hi, thanks for reaching out to Atlantic Dental! Would you like us to find a time for your first visit? Just reply. Reply STOP to opt out.');
    expect(fillTemplate(s2.template, values)).toBe("Hi, it's the Atlantic Dental virtual assistant. I can book your first visit by text in a minute. Want me to find a time? Reply STOP to opt out.");
  });

  it('the app\'s lists carry the three seeds and their audiences, and no key looks like a created one', () => {
    for (const w of TABLES) {
      expect(WORKFLOW_SEEDS.map((s) => s.key), w.key).toContain(w.key);
      const audience = AUDIENCES.find((a) => a.key === w.audience);
      expect(audience, w.key).toBeDefined();
      // saveSettings holds a cadence to the kind it was created with; the timing's shape follows the anchor.
      expect(audience?.kind, w.key).toBe(w.kind);
      for (const step of settingsOf(w.seed).steps) expect('hours' in step.timing, `${w.key} ${step.id}`).toBe(audience?.anchor === 'instant');
      // A created workflow's key ends `_<digits>` (store.ts keyFor), so a seed with such a key could be skipped by a create.
      expect(w.key).not.toMatch(/_\d+$/);
    }
  });
});
