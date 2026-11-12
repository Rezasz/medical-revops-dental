import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, tmpDb, type TmpDb } from '../../../test/helpers.js';
import { seedAtlanticSetup } from '../../seed/atlanticSetup.js';
import type { CadenceSettings } from '../../contracts.js';
import { CAPS_SETTING, getWorkflow, listWorkflows, saveSettings, seedWorkflows } from '../store.js';
import { checkCadenceSettings } from '../templates.js';
import { AUDIENCES } from '../audiences.js';
import { RECALL_SEED } from './recall.js';

let restore: (() => void) | null = null;
let t: TmpDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

/** A migrated database with the Atlantic install's teams and scenarios, which the seed's task and assistant step name. */
function atlanticDb(): TmpDb['db'] {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  t = tmpDb();
  seedAtlanticSetup(t.db);
  return t.db;
}

const STOP_EN = 'Reply STOP to opt out.';
const STOP_ES = 'Responda STOP para no recibir más mensajes.';

// Spec §6.5 and the contract's table, typed out once more here: what each step is and says, word for word.
const TABLE = [
  { id: 's1', day: -30, kind: 'message', channel: 'preferred', label: undefined, subject: 'Time to book your cleaning', text: "Hi {first_name}, it's {practice_name}. Your next cleaning is due next month. Reply here and we'll find a time that works for you. Reply STOP to opt out." },
  { id: 's2', day: 0, kind: 'message', channel: 'sms', label: undefined, subject: undefined, text: 'Hi {first_name}, your cleaning at {practice_name} is due now. Want us to find you a time this week or next? Just reply. Reply STOP to opt out.' },
  { id: 's3', day: 14, kind: 'message', channel: 'sms', label: undefined, subject: undefined, text: "Hi {first_name}, a reminder from {practice_name}: you're due for your cleaning. Reply with a day that suits you and we'll take care of the rest. Reply STOP to opt out." },
  { id: 's4', day: 30, kind: 'assistant', channel: 'sms', label: undefined, subject: undefined, text: 'Hi {first_name}, this is the {practice_name} virtual assistant. I can book your cleaning right here by text. Would mornings or afternoons be better? Reply STOP to opt out.' },
  { id: 's5', day: 45, kind: 'call', channel: undefined, label: 'Assistant call', subject: undefined, text: "Hi {first_name}, {practice_name} here. We'd love to see you for your cleaning. Reply here or call us at {practice_phone}. Reply STOP to opt out." },
  { id: 's6', day: 60, kind: 'call', channel: undefined, label: 'Second call or text', subject: undefined, text: "Hi {first_name}, it's {practice_name}. Your cleaning is overdue. Reply with a good day and we'll book it for you. Reply STOP to opt out." },
  { id: 's7', day: 90, kind: 'message', channel: 'preferred', label: 'Reactivation', subject: 'We miss you at {practice_name}', text: "Hi {first_name}, it's been a while since your last cleaning at {practice_name}. Reply to book, or call {practice_phone}. Reply STOP to opt out." },
] as const;

const settingsOf = (): CadenceSettings => RECALL_SEED.settings as CadenceSettings;

describe('the Recall seed', () => {
  it('the seed follows §6.5: −30 preferred, due-date SMS, +14 SMS, +30 assistant, +45 and +60 calls as SMS, +90, then a Front Office task', () => {
    expect(RECALL_SEED).toMatchObject({
      key: 'recall',
      name: 'Recall',
      description: 'Patients due or overdue for a cleaning, from a month before the due date',
      pattern: 'cadence',
      kind: 'recall',
      on_in_atlantic: true,
      banner: null,
    });
    const s = settingsOf();
    expect(s.audience).toEqual({ key: 'recall_due', params: {} });
    expect(s.exit_on).toEqual(['booked', 'replied']);
    expect(s.on_exhausted).toEqual({ team_key: 'front_office', title: 'Recall: no reply after 90 days' });
    expect(s.daily_cap).toBe(50);
    expect(s.steps.map((x) => x.id)).toEqual(TABLE.map((x) => x.id));
    s.steps.forEach((step, i) => {
      const want = TABLE[i]!;
      expect(step.kind, want.id).toBe(want.kind);
      // Every step is at 10:00 practice time, on its day from the due date.
      expect(step.timing, want.id).toEqual({ day: want.day, at: '10:00' });
      expect(step.label, want.id).toBe(want.label);
      if (step.kind === 'task') throw new Error(`${want.id} is a task: the seed's only task is on_exhausted`);
      if (step.kind === 'call') {
        expect(step.fallback.template, want.id).toBe(want.text);
        expect(Object.keys(step), want.id).not.toContain('channel');
        return;
      }
      expect(step.template, want.id).toBe(want.text);
      expect(step.channel, want.id).toBe(want.channel);
      expect(step.subject, want.id).toBe(want.subject);
      if (step.kind === 'assistant') expect(step.scenario_key).toBe('recall_reply');
    });
  });

  it('every English and Spanish text passes the engine\'s template checks', () => {
    const db = atlanticDb();
    // The whole check: placeholders, STOP, lengths, the outbound guardrails over sample values, scenario and team keys.
    expect(() => checkCadenceSettings(db, RECALL_SEED.settings, AUDIENCES)).not.toThrow();

    const bodies = settingsOf().steps.flatMap((step) => {
      if (step.kind === 'task') return [];
      const texts = step.kind === 'call' ? step.fallback : step;
      return [{ id: step.id, en: texts.template, es: texts.template_es }];
    });
    expect(bodies.map((b) => b.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6', 's7']);
    const fields = (text: string): string[] => [...text.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] as string).sort();
    for (const b of bodies) {
      expect(b.en.endsWith(STOP_EN), `${b.id} en`).toBe(true);
      // Every Spanish text is there, ends with the Spanish STOP line, says the same with the same fields, and is not the English.
      expect(b.es, `${b.id} es`).toBeTypeOf('string');
      const es = b.es as string;
      expect(es.endsWith(STOP_ES), `${b.id} es`).toBe(true);
      expect(es, `${b.id} es`).not.toBe(b.en);
      expect(fields(es), `${b.id} fields`).toEqual(fields(b.en));
      expect(es.length, `${b.id} es length`).toBeLessThanOrEqual(480);
      // No treatment, provider, amount or diagnosis, in either language.
      for (const text of [b.en, es]) {
        expect(text, b.id).not.toMatch(/\d|\$|€|\bDr\b|crown|filling|implant|root canal|cavit|corona|empaste|caries|endodon|doctor|dentista/i);
      }
    }
    // The only subjects are the English ones: the step type has no Spanish subject.
    expect(settingsOf().steps.flatMap((x) => (x.kind === 'message' && x.subject ? [x.subject] : []))).toEqual(['Time to book your cleaning', 'We miss you at {practice_name}']);
  });

  it('on under the atlantic profile, off under none, and never written over an edit', () => {
    const db = atlanticDb();
    const log = captureLogger();
    const out = seedWorkflows(db, 'atlantic', [RECALL_SEED], { log: log.log });
    expect(out).toEqual({ written: ['recall'], skipped: [] });
    expect(log.lines().filter((l) => l.msg === 'workflow seed skipped')).toEqual([]);
    const all = listWorkflows(db);
    expect(all.map((w) => [w.key, w.pattern, w.kind, w.status, w.version])).toEqual([['recall', 'cadence', 'recall', 'on', 1]]);
    expect(all[0]?.settings).toEqual(RECALL_SEED.settings);
    // The gate's batch cap is the cadence's own daily cap.
    expect(JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CAPS_SETTING) as string)).toMatchObject({ recall: 50 });
    expect(db.prepare("SELECT seeded FROM workflows WHERE key = 'recall'").pluck().get()).toBe(1);

    // An edit stays: a second seed writes nothing and the version and settings are the admin's.
    const edited: CadenceSettings = { ...settingsOf(), daily_cap: 40 };
    saveSettings(db, 'recall', edited, { kind: 'system' });
    expect(seedWorkflows(db, 'atlantic', [RECALL_SEED])).toEqual({ written: [], skipped: [] });
    expect(getWorkflow(db, 'recall')).toMatchObject({ version: 2, settings: { daily_cap: 40 } });
    db.prepare("UPDATE workflows SET status = 'off' WHERE key = 'recall'").run();
    seedWorkflows(db, 'atlantic', [RECALL_SEED]);
    expect(getWorkflow(db, 'recall')?.status).toBe('off');

    // Under none the same seed is written, off.
    t?.cleanup();
    t = tmpDb();
    seedAtlanticSetup(t.db);
    expect(seedWorkflows(t.db, 'none', [RECALL_SEED])).toEqual({ written: ['recall'], skipped: [] });
    expect(listWorkflows(t.db).map((w) => [w.key, w.status])).toEqual([['recall', 'off']]);
  });
});
