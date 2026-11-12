import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, makeDeps, testAudience, testCadence, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type CadenceSettings, type CadenceStep } from '../contracts.js';
import { openPatientConversation, updateConversation } from '../conversations/core.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { checkPreviewToken, issuePreviewToken, previewCadence } from './preview.js';
import { startRun } from './runs.js';
import { insertWorkflow } from './store.js';

const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const TODAY = '2026-11-10';
const NOW = phx(TODAY, '10:00');

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(() => {
  made?.tmp.cleanup();
  made = undefined;
  setClockForTests(null);
});

const EN = 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.';
const ES = 'Hola {first_name}, es hora de su limpieza en {practice_name}. Responda para reservar, o STOP para no recibir.';
const step = (): Extract<CadenceStep, { kind: 'message' }> => ({ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: EN, template_es: ES });

const TABLES = ['workflows', 'workflow_versions', 'workflow_runs', 'workflow_run_steps', 'workflow_daily', 'settings', 'conversations', 'conversation_events'];

describe('the audience preview', () => {
  it('counts, exclusions by reason and the first batch, and nothing written', () => {
    setClockForTests(() => NOW.getTime());
    made = makeDeps();
    const { deps } = made;
    const db = deps.db;
    for (let i = 1; i <= 12; i += 1) {
      const n = String(i).padStart(2, '0');
      addCrmPatient(db, { id: `p_e${n}`, first_name: i === 1 ? 'Alba' : `Quill${n}`, phone: `+160255501${n}`, recall_due: TODAY, contact_email: false, preferred_language: i === 1 ? 'es' : 'en' });
    }
    addCrmPatient(db, { id: 'p_x_inactive', phone: '+16025550131', recall_due: TODAY, status: 'inactive' });
    addCrmPatient(db, { id: 'p_x_noaddr', phone: null, email: null, recall_due: TODAY });
    addCrmPatient(db, { id: 'p_x_opted', phone: '+16025550133', recall_due: TODAY, contact_email: false });
    db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('sms', '+16025550133', '2026-11-01T00:00:00.000Z')").run();
    addCrmPatient(db, { id: 'p_x_off', phone: '+16025550134', recall_due: TODAY, contact_email: false });
    const off = openPatientConversation(db, { channel: 'sms', address: '+16025550134', patient_id: 'p_x_off' }, { kind: 'system' }).conversation;
    updateConversation(db, off.id, { assistant: 'off' }, { kind: 'system' });
    addCrmPatient(db, { id: 'p_x_other', phone: '+16025550135', recall_due: TODAY, contact_email: false });
    const aud = testAudience();
    const settings: CadenceSettings = testCadence({ steps: [step()], daily_cap: 11 });
    const other = insertWorkflow(db, { key: 'wf_other', name: 'Other', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null }, settings, { kind: 'system' });
    startRun(db, other.id, 'patient', { subject_id: 'p_x_other', patient_id: 'p_x_other', conversation_id: null, audience_ref: `due:${TODAY}`, anchor: TODAY, rank: 0, first_name: null, language: null }, { step_id: 's1', due_at: NOW, passed_offset: null }, NOW);
    const wf = insertWorkflow(db, { key: 'wf_recall', name: 'Recall', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, testCadence(), { kind: 'system' });

    const counts = (): Record<string, number> =>
      Object.fromEntries([...TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get() as number]), ['changes', db.prepare('SELECT total_changes()').pluck().get() as number]]);
    const before = counts();
    const preview = previewCadence(deps, wf, settings, aud, NOW);
    expect(counts()).toEqual(before);

    expect(preview.count).toBe(12);
    expect(preview.batch).toBe(11);
    expect(preview.daily_cap).toBe(11);
    expect(preview.excluded).toEqual({ opted_out: 1, no_address: 1, assistant_off: 1, inactive: 1, in_other_run: 1 });
    expect(preview.unavailable_fields).toEqual([]);
    // The first batch is the first 11 by rank and subject, of which 10 are shown.
    expect(preview.first_batch.map((m) => m.patient_id)).toEqual(['p_e01', 'p_e02', 'p_e03', 'p_e04', 'p_e05', 'p_e06', 'p_e07', 'p_e08', 'p_e09', 'p_e10']);
    expect(preview.first_batch[0]).toEqual({
      patient_id: 'p_e01',
      name: 'Alba Testperson',
      step_id: 's1',
      channel: 'sms',
      message: 'Hola Alba, es hora de su limpieza en Atlantic Dental. Responda para reservar, o STOP para no recibir.',
      skipped: null,
      due_at: NOW.toISOString(),
    });
    expect(preview.first_batch[1]?.message).toBe('Hi Quill02, it is time for your cleaning at Atlantic Dental. Reply to book, or STOP to opt out.');
    expect(preview.expires_at).toBe(new Date(NOW.getTime() + 15 * 60_000).toISOString());
    expect(checkPreviewToken(parseSettingsKey(deps.env.SETTINGS_KEY), 'wf_recall', settings, preview.token)).toBe('ok');

    // A field the practice cannot fill shows only when a template uses it.
    const pay = testAudience({ fields: ['pay_link'], unavailableFields: () => ['pay_link'] });
    expect(previewCadence(deps, wf, settings, pay, NOW).unavailable_fields).toEqual([]);
    const withPay = testCadence({ steps: [{ ...step(), template: `${EN} {pay_link}` }], daily_cap: 11 });
    expect(previewCadence(deps, wf, withPay, pay, NOW).unavailable_fields).toEqual(['pay_link']);
    expect(counts()).toEqual(before);
  });

  it('a token is bound to the key, the settings and 15 minutes', () => {
    const issued = Date.parse('2026-11-10T17:00:00.000Z');
    let real = issued;
    setClockForTests(() => real);
    const key = parseSettingsKey(testEnv().SETTINGS_KEY);
    const settings = testCadence();
    const { token, expires_at } = issuePreviewToken(key, 'wf_a', settings);
    expect(expires_at).toBe('2026-11-10T17:15:00.000Z');
    expect(token).not.toContain('wf_a');
    expect(checkPreviewToken(key, 'wf_a', settings, token)).toBe('ok');

    // The same settings in another key order are the same settings.
    const { daily_cap, on_exhausted, exit_on, steps, audience } = settings;
    expect(checkPreviewToken(key, 'wf_a', { daily_cap, on_exhausted, exit_on, steps, audience } as CadenceSettings, token)).toBe('ok');
    // Another workflow, other settings, a tampered or malformed token, another install's key: stale.
    expect(checkPreviewToken(key, 'wf_b', settings, token)).toBe('stale');
    expect(checkPreviewToken(key, 'wf_a', { ...settings, daily_cap: 21 }, token)).toBe('stale');
    expect(checkPreviewToken(key, 'wf_a', { ...settings, audience: { key: 'test_recall', params: { days: 31 } } }, token)).toBe('stale');
    const [exp, sig] = token.split('.') as [string, string];
    expect(checkPreviewToken(key, 'wf_a', settings, `${Number(exp) + 3_600_000}.${sig}`)).toBe('stale');
    expect(checkPreviewToken(key, 'wf_a', settings, `${exp}.${sig.slice(0, -2)}AA`)).toBe('stale');
    expect(checkPreviewToken(key, 'wf_a', settings, `${exp}.${sig.slice(0, 10)}`)).toBe('stale');
    expect(checkPreviewToken(key, 'wf_a', settings, 'not-a-token')).toBe('stale');
    expect(checkPreviewToken(key, 'wf_a', settings, '')).toBe('stale');
    expect(checkPreviewToken(Buffer.alloc(32, 7), 'wf_a', settings, token)).toBe('stale');

    // 15 minutes of real time: 14:59 is accepted, 15:01 refused, and demo time never moves it.
    real = issued + 14 * 60_000 + 59_000;
    expect(checkPreviewToken(key, 'wf_a', settings, token)).toBe('ok');
    real = issued + 15 * 60_000 + 1_000;
    expect(checkPreviewToken(key, 'wf_a', settings, token)).toBe('stale');
    setDemoOffsetMs(-3_600_000);
    expect(checkPreviewToken(key, 'wf_a', settings, token)).toBe('stale');
  });

  it('a step goes on the channel the engine takes, and shows as skipped when the gate will refuse it as opted out', () => {
    setClockForTests(() => NOW.getTime());
    made = makeDeps();
    const { deps } = made;
    const db = deps.db;
    // SMS opted out, email allowed: the engine tries SMS first (brief decision 8), the gate answers opted_out and the
    // step is skipped. Preferring email puts email first. Nothing opted out: SMS.
    addCrmPatient(db, { id: 'p_m1_sms_out', phone: '+16025550161', email: 'p.m1@example.com', recall_due: TODAY });
    addCrmPatient(db, { id: 'p_m2_prefers_email', phone: '+16025550162', email: 'p.m2@example.com', preferred_channel: 'email', recall_due: TODAY });
    addCrmPatient(db, { id: 'p_m3_open', phone: '+16025550163', email: 'p.m3@example.com', recall_due: TODAY });
    for (const phone of ['+16025550161', '+16025550162']) {
      db.prepare("INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('sms', ?, '2026-11-01T00:00:00.000Z')").run(phone);
    }
    const wf = insertWorkflow(db, { key: 'wf_ch', name: 'Channels', description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    const shown = (channel: 'preferred' | 'sms') =>
      previewCadence(deps, wf, testCadence({ steps: [{ ...step(), channel }] }), testAudience(), NOW).first_batch.map((m) => [m.patient_id, m.channel, m.skipped, m.message !== null]);
    const SKIPPED_SMS = ['p_m1_sms_out', 'sms', 'opted_out', false];
    const OPEN_SMS = ['p_m3_open', 'sms', null, true];
    expect(shown('preferred')).toEqual([SKIPPED_SMS, ['p_m2_prefers_email', 'email', null, true], OPEN_SMS]);
    expect(shown('sms')).toEqual([SKIPPED_SMS, ['p_m2_prefers_email', 'sms', 'opted_out', false], OPEN_SMS]);
  });

  it('a token with the spare bits of its last character changed is refused, as any altered token is', () => {
    setClockForTests(() => Date.parse('2026-11-10T17:00:00.000Z'));
    const key = parseSettingsKey(testEnv().SETTINGS_KEY);
    const settings = testCadence();
    const { token } = issuePreviewToken(key, 'wf_a', settings);
    const [exp, sig] = token.split('.') as [string, string];
    // 32 bytes take 43 base64url characters: the last one carries 4 bits of the MAC and 2 spare bits.
    expect(sig).toHaveLength(43);
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const at = ALPHABET.indexOf(sig.at(-1) as string);
    for (const spare of [1, 2, 3]) {
      const altered = `${sig.slice(0, -1)}${ALPHABET[at ^ spare]}`;
      // The same MAC bytes, written another way.
      expect(Buffer.from(altered, 'base64url').equals(Buffer.from(sig, 'base64url'))).toBe(true);
      expect(checkPreviewToken(key, 'wf_a', settings, `${exp}.${altered}`), `spare ${spare}`).toBe('stale');
    }
    expect(checkPreviewToken(key, 'wf_a', settings, token)).toBe('ok');
  });
});
