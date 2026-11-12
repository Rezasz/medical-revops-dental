import { afterEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, tmpDb, type TmpDb } from '../../../test/helpers.js';
import { seedAtlanticSetup } from '../../seed/atlanticSetup.js';
import type { CadenceSettings } from '../../contracts.js';
import { AUDIENCES } from '../audiences.js';
import { CAPS_SETTING, getWorkflow, listWorkflows, saveSettings, seedWorkflows } from '../store.js';
import { checkCadenceSettings } from '../templates.js';
import { BALANCE_SEED } from './balance.js';

let restore: (() => void) | null = null;
let t: TmpDb | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

/** A migrated database with the Atlantic install's teams and scenarios, which the seed's tasks name. */
function atlanticDb(): TmpDb['db'] {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  t = tmpDb();
  seedAtlanticSetup(t.db);
  return t.db;
}

const STOP_EN = /Reply STOP to (opt out|unsubscribe)\.$/;
const STOP_ES = /Responda STOP para (no recibir más mensajes|cancelar la suscripción)\.$/;

// Spec §6.5 and the contract's table, typed out once more here: what each step is and says, word for word.
const MESSAGES = [
  { id: 's1', day: 1, channel: 'email', subject: 'A message from {practice_name} billing', text: "Hi {first_name}, there's a balance on your account at {practice_name}. You can see it and pay securely here: {pay_link}. Questions? Reply to this email or call {practice_phone}. Reply STOP to unsubscribe." },
  { id: 's2', day: 7, channel: 'sms', subject: undefined, text: "Hi {first_name}, a reminder from {practice_name}: there's a balance on your account. See it and pay securely: {pay_link}. Questions? Just reply. Reply STOP to opt out." },
  { id: 's3', day: 14, channel: 'email', subject: 'Your account at {practice_name}', text: 'Hi {first_name}, your account at {practice_name} still shows a balance. You can pay securely here: {pay_link}, or reply and our billing team will help. Reply STOP to unsubscribe.' },
  { id: 's4', day: 21, channel: 'sms', subject: undefined, text: 'Hi {first_name}, {practice_name} here. Your balance is still open. Pay securely at {pay_link} or call {practice_phone} to set up a plan. Reply STOP to opt out.' },
] as const;

const settingsOf = (): CadenceSettings => BALANCE_SEED.settings as CadenceSettings;

describe('the Balance reminders seed', () => {
  it('day 1 email, 7 SMS, 14 email, 21 SMS, 30 Billing task, 45 Billing escalation at high priority', () => {
    expect(BALANCE_SEED).toMatchObject({
      key: 'balance_reminders',
      name: 'Balance reminders',
      description: 'Patients with a balance older than 30 days. Never an amount',
      pattern: 'cadence',
      kind: 'balance',
      on_in_atlantic: true,
      banner: null,
    });
    const s = settingsOf();
    expect(s.audience).toEqual({ key: 'balance_aging', params: {} });
    // A reply goes to balance_reply (Billing) and pays end the run; the escalation task is the end, so nothing is exhausted.
    expect(s.exit_on).toEqual(['paid', 'replied']);
    expect(s.on_exhausted).toBeNull();
    expect(s.daily_cap).toBe(50);
    expect(s.steps.map((x) => x.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    // Every step is at 10:00 practice time, on its day from the day the patient entered the audience.
    expect(s.steps.map((x) => x.timing)).toEqual([1, 7, 14, 21, 30, 45].map((day) => ({ day, at: '10:00' })));

    s.steps.slice(0, 4).forEach((step, i) => {
      const want = MESSAGES[i]!;
      expect(step.kind, want.id).toBe('message');
      if (step.kind !== 'message') throw new Error(`${want.id} is not a message`);
      expect(step.channel, want.id).toBe(want.channel);
      expect(step.subject, want.id).toBe(want.subject);
      expect(step.template, want.id).toBe(want.text);
      expect(step.label, want.id).toBeUndefined();
    });
    // The two Billing tasks: the day-30 one at normal priority, the day-45 escalation at high, with its label.
    expect(s.steps[4]).toEqual({ id: 's5', timing: { day: 30, at: '10:00' }, kind: 'task', team_key: 'billing', title: 'Balance: no payment after 30 days', priority: 'normal' });
    expect(s.steps[5]).toEqual({ id: 's6', timing: { day: 45, at: '10:00' }, kind: 'task', team_key: 'billing', title: 'Balance: escalation after 45 days', priority: 'high', label: 'Escalation' });
  });

  it('every English and Spanish text passes the engine\'s checks and has no amount', () => {
    const db = atlanticDb();
    // The whole check: placeholders, STOP, lengths, the outbound guardrails over sample values, scenario and team keys.
    expect(() => checkCadenceSettings(db, BALANCE_SEED.settings, AUDIENCES)).not.toThrow();

    const bodies = settingsOf().steps.flatMap((step) => (step.kind === 'message' ? [{ id: step.id, en: step.template, es: step.template_es, subject: step.subject }] : []));
    expect(bodies.map((b) => b.id)).toEqual(['s1', 's2', 's3', 's4']);
    const fields = (text: string): string[] => [...text.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1] as string).sort();
    for (const b of bodies) {
      expect(b.en, `${b.id} en`).toMatch(STOP_EN);
      // The Spanish text is there, ends with a Spanish STOP line, says the same with the same fields, and is not the English.
      expect(b.es, `${b.id} es`).toBeTypeOf('string');
      const es = b.es as string;
      expect(es, `${b.id} es`).toMatch(STOP_ES);
      expect(es, `${b.id} es`).not.toBe(b.en);
      expect(fields(es), `${b.id} fields`).toEqual(fields(b.en));
      expect(es.length, `${b.id} es length`).toBeLessThanOrEqual(480);
      // Each reminder carries the patient's own link, and the only fields are the practice's and the link.
      expect(fields(b.en), b.id).toContain('pay_link');
      for (const f of fields(b.en)) expect(['first_name', 'practice_name', 'practice_phone', 'pay_link'], `${b.id} {${f}}`).toContain(f);
      // No amount of any kind, in either language, in the text or the subject: no digit, no currency, no "owe" or "debe".
      for (const text of [b.en, es, b.subject ?? '']) {
        expect(text, b.id).not.toMatch(/\d|\$|€|£|\b(owe|owes|owed|owing|debe|debes|deuda|adeuda)\b/i);
      }
    }
    // The only subjects are the two email steps', in English (a step has no Spanish subject).
    expect(bodies.map((b) => b.subject)).toEqual(['A message from {practice_name} billing', undefined, 'Your account at {practice_name}', undefined]);
    // The tasks name no amount either.
    for (const step of settingsOf().steps) if (step.kind === 'task') expect(step.title).not.toMatch(/\d{3,}|\$/);
  });

  it('on under the atlantic profile with no skipped seed, off under none, and never written over an edit', () => {
    const db = atlanticDb();
    const log = captureLogger();
    const out = seedWorkflows(db, 'atlantic', [BALANCE_SEED], { log: log.log });
    expect(out).toEqual({ written: ['balance_reminders'], skipped: [] });
    expect(log.lines().filter((l) => l.msg === 'workflow seed skipped')).toEqual([]);
    const all = listWorkflows(db);
    expect(all.map((w) => [w.key, w.pattern, w.kind, w.status, w.version])).toEqual([['balance_reminders', 'cadence', 'balance', 'on', 1]]);
    expect(all[0]?.settings).toEqual(BALANCE_SEED.settings);
    // The gate's batch cap is the cadence's own daily cap.
    expect(JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CAPS_SETTING) as string)).toMatchObject({ balance_reminders: 50 });
    expect(db.prepare("SELECT seeded FROM workflows WHERE key = 'balance_reminders'").pluck().get()).toBe(1);

    // An edit stays.
    saveSettings(db, 'balance_reminders', { ...settingsOf(), daily_cap: 40 }, { kind: 'system' });
    expect(seedWorkflows(db, 'atlantic', [BALANCE_SEED])).toEqual({ written: [], skipped: [] });
    expect(getWorkflow(db, 'balance_reminders')).toMatchObject({ version: 2, settings: { daily_cap: 40 } });

    // Under none the same seed is written, off.
    t?.cleanup();
    t = tmpDb();
    seedAtlanticSetup(t.db);
    expect(seedWorkflows(t.db, 'none', [BALANCE_SEED])).toEqual({ written: ['balance_reminders'], skipped: [] });
    expect(listWorkflows(t.db).map((w) => [w.key, w.status])).toEqual([['balance_reminders', 'off']]);
  });

  it('its key is not shaped like a created workflow\'s, so a create never takes it', () => {
    expect(BALANCE_SEED.key).not.toMatch(/_\d+$/);
  });
});
