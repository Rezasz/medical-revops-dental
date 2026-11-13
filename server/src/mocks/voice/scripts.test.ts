import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Patient, Practice } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { ATLANTIC_STAFF } from '../../seed/atlantic.js';
import { buildMocksApp, createMockContext, type MockContext, type MockModule } from '../app.js';
import { generateDentrixDataset } from '../dentrix/generate.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { parseMocksEnv } from '../env.js';
import { openMocksStore } from '../store.js';
import { advanceCalls, agentSay, answerOutbound, listMockCalls, newCallerNumber, placeOutboundCall, setCallee, setDesk, simulateInboundCall, type MockCall } from './calls.js';
import { createVoiceModule } from './module.js';
import { CALL_SCRIPTS, NEW_CALLERS, expandLines, formatDob, scriptByKey } from './scripts.js';

const PRACTICE_PHONE = '+16025550100';
const PATIENT_PHONE = '+16025550142';
const T0 = Date.UTC(2026, 10, 10, 17, 0, 0);
const DELAY = 1500;
let clock = T0;

const PATIENT: Patient = {
  id: 'pat_1',
  first_name: 'Tessa',
  last_name: 'Brandt',
  date_of_birth: '1987-03-04',
  phone: PATIENT_PHONE,
  email: null,
  household_id: null,
  preferred_channel: 'sms',
  preferred_language: 'en',
  contact_prefs: { sms: true, email: true, phone: true },
  insurance: null,
  recall_type: null,
  recall_due: null,
  last_visit: null,
  medical_alert: false,
  status: 'active',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const fixture: MockModule = {
  name: 'fixture',
  seed(ctx) {
    const practice: Practice = { name: 'Test Dental', time_zone: 'America/Phoenix', phone: PRACTICE_PHONE, email: 'frontdesk@example.com', address: { line1: '1 Test Way', city: 'Phoenix', state: 'AZ', zip: '85016' } };
    ctx.store.put('practice', 'practice', practice);
    ctx.store.put('patient', PATIENT.id, PATIENT);
  },
  register(_app, ctx) {
    this.seed?.(ctx);
  },
};

const open: RunningMocks[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const m of open.splice(0)) await m.close();
});

async function setup(modules: MockModule[]): Promise<MockContext> {
  clock = T0;
  setClockForTests(() => clock);
  const m = await startMocks({ modules: [...modules, createVoiceModule({ pollMs: 3_600_000 })] });
  open.push(m);
  return m.ctx;
}

const tick = (ctx: MockContext, ms: number): void => {
  clock += ms;
  advanceCalls(ctx);
};
const one = (ctx: MockContext, id: string): MockCall => {
  const call = listMockCalls(ctx).find((c) => c.id === id);
  expect(call, 'the call exists').toBeDefined();
  return call as MockCall;
};
const said = (ctx: MockContext, id: string): string[] => one(ctx, id).turns.filter((t) => t.speaker === 'caller').map((t) => t.text);

describe('a scripted caller', () => {
  it('speaks after each agent turn and hangs up after its last line', async () => {
    const ctx = await setup([fixture]);
    const script = scriptByKey('reschedule', 'inbound');
    expect(script).not.toBeNull();
    const lines = expandLines(script as NonNullable<typeof script>, PATIENT);
    expect(lines.length).toBeGreaterThan(2);
    const { id } = simulateInboundCall(ctx, { from: PATIENT_PHONE, script: 'reschedule', patient_id: 'pat_1' });
    // The app answers first; the caller then waits for it.
    agentSay(ctx, id, { text: 'Thanks for calling.' });
    tick(ctx, DELAY - 1);
    expect(said(ctx, id)).toEqual([]);
    for (const [i, line] of lines.entries()) {
      tick(ctx, 1);
      expect(said(ctx, id)).toEqual(lines.slice(0, i + 1));
      // It says nothing more until the agent has spoken again.
      tick(ctx, 10 * DELAY);
      expect(said(ctx, id)).toEqual(lines.slice(0, i + 1));
      expect(one(ctx, id).state, `after line ${i + 1}: ${line.length} characters`).toBe('in_progress');
      agentSay(ctx, id, { text: `Understood, number ${i + 1}.` });
      if (i < lines.length - 1) tick(ctx, DELAY - 1);
    }
    // The agent has answered its last line: it hangs up after the pause.
    tick(ctx, DELAY - 1);
    expect(one(ctx, id).state).toBe('in_progress');
    tick(ctx, 1);
    expect(one(ctx, id)).toMatchObject({ state: 'ended', end_reason: 'completed', hung_up_by: 'caller' });
    expect(said(ctx, id)).toEqual(lines);
  });

  it('sent to the front desk hangs up five seconds after the desk answers', async () => {
    const ctx = await setup([fixture]);
    const { id } = simulateInboundCall(ctx, { from: PATIENT_PHONE, script: 'person', patient_id: 'pat_1' });
    tick(ctx, 10_000);
    tick(ctx, 3000);
    expect(one(ctx, id)).toMatchObject({ state: 'in_progress', answered_by: 'desk' });
    tick(ctx, 4999);
    expect(one(ctx, id).state).toBe('in_progress');
    tick(ctx, 1);
    expect(one(ctx, id)).toMatchObject({ state: 'ended', end_reason: 'completed', hung_up_by: 'caller', desk_ms: 5000, duration_s: 5, turns: [] });
  });

  it('reaching the box leaves its message there', async () => {
    const ctx = await setup([fixture]);
    setDesk(ctx, 'busy');
    const { id } = simulateInboundCall(ctx, { from: PATIENT_PHONE, script: 'voicemail', patient_id: 'pat_1' });
    tick(ctx, 10_000);
    tick(ctx, 20_000);
    expect(one(ctx, id)).toMatchObject({ state: 'in_progress', answered_by: 'voicemail' });
    tick(ctx, DELAY - 1);
    expect(one(ctx, id).turns).toEqual([]);
    tick(ctx, 1);
    expect(one(ctx, id)).toMatchObject({ state: 'ended', end_reason: 'voicemail' });
    expect(one(ctx, id).turns).toEqual([expect.objectContaining({ speaker: 'caller', voicemail: true, text: expect.stringContaining('Tessa Brandt') })]);
  });

  it('on an outbound call answers the opening, line by line', async () => {
    const ctx = await setup([fixture]);
    setCallee(ctx, PATIENT_PHONE, 'person', 'recall_yes');
    const { id } = placeOutboundCall(ctx, { from: PRACTICE_PHONE, to: PATIENT_PHONE, say: 'Hello, this is Test Dental.' });
    advanceCalls(ctx);
    advanceCalls(ctx);
    expect(one(ctx, id)).toMatchObject({ state: 'in_progress', answered_by: 'person', script: 'recall_yes' });
    const lines = expandLines(scriptByKey('recall_yes', 'outbound') as NonNullable<ReturnType<typeof scriptByKey>>, PATIENT);
    for (const [i] of lines.entries()) {
      tick(ctx, DELAY);
      expect(said(ctx, id)).toEqual(lines.slice(0, i + 1));
      agentSay(ctx, id, { text: 'Okay.' });
    }
    tick(ctx, DELAY);
    expect(one(ctx, id)).toMatchObject({ state: 'ended', hung_up_by: 'caller' });
  });

  it('can be chosen by the simulator when the callee is asked', async () => {
    const ctx = await setup([fixture]);
    const { id } = placeOutboundCall(ctx, { from: PRACTICE_PHONE, to: PATIENT_PHONE, say: 'Hello, this is Test Dental.' });
    advanceCalls(ctx);
    advanceCalls(ctx);
    answerOutbound(ctx, id, 'person', 'stop_calls');
    tick(ctx, DELAY);
    expect(said(ctx, id)).toEqual([expect.stringContaining('Tessa Brandt')]);
  });
});

describe('the scripts', () => {
  it('placeholders come from the Dentrix record', async () => {
    clock = T0;
    setClockForTests(() => clock);
    const m = await startMocks({ modules: [dentrixModule, createVoiceModule({ pollMs: 3_600_000 })] });
    open.push(m);
    const ctx = m.ctx;
    const patient = ctx.store.list<Patient>('patient').find((p) => p.phone !== null) as Patient;
    // Written by the test from the record, not by the module's own formatter.
    const born = new Date(`${patient.date_of_birth}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    expect(born).toMatch(/^[A-Z][a-z]+ \d{1,2}, \d{4}$/);

    const { id } = simulateInboundCall(ctx, { from: patient.phone as string, script: 'reschedule', patient_id: patient.id });
    agentSay(ctx, id, { text: 'Thanks for calling.' });
    for (let i = 0; i < 3; i++) {
      tick(ctx, DELAY);
      agentSay(ctx, id, { text: 'Okay.' });
    }
    const lines = said(ctx, id);
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(`My name is ${patient.first_name} ${patient.last_name}.`);
    expect(lines[2]).toBe(`My date of birth is ${born}.`);
    expect(lines.join(' ')).not.toMatch(/[{}]/);
    expect(formatDob('1987-03-04')).toBe('March 4, 1987');
    expect(formatDob('2001-12-31')).toBe('December 31, 2001');

    // A caller who is not on file takes one of the invented people, and their own number.
    const number = newCallerNumber(ctx);
    const fresh = simulateInboundCall(ctx, { from: number, script: 'new_patient' });
    agentSay(ctx, fresh.id, { text: 'Thanks for calling.' });
    tick(ctx, DELAY);
    agentSay(ctx, fresh.id, { text: 'Okay.' });
    tick(ctx, DELAY);
    const intro = said(ctx, fresh.id)[1] ?? '';
    expect(NEW_CALLERS.some((c) => intro.includes(`${c.first_name} ${c.last_name}`) && intro.includes(formatDob(c.date_of_birth)))).toBe(true);

    // An outbound call names the patient who owns the number it dialled.
    setCallee(ctx, patient.phone as string, 'person', 'recall_later');
    const out = placeOutboundCall(ctx, { from: PRACTICE_PHONE, to: patient.phone as string, say: 'Hello, this is the practice.' });
    advanceCalls(ctx);
    advanceCalls(ctx);
    tick(ctx, DELAY);
    const owners = ctx.store.list<Patient>('patient').filter((p) => p.phone === patient.phone);
    expect(owners.some((p) => said(ctx, out.id)[0] === `Yes, this is ${p.first_name}.`)).toBe(true);
  });

  it('no line names a staff member of the Atlantic seed or FD-8\'s practice', () => {
    const providers = generateDentrixDataset({ seed: 20261110, today: '2026-11-10' }).providers;
    const names = [...ATLANTIC_STAFF.map((s) => `${s.first_name} ${s.last_name}`), ...providers.map((p) => p.name)];
    const tokens = [
      ...new Set(
        names
          .flatMap((n) => n.split(/\s+/))
          .map((t) => t.replace(/[^\p{L}]/gu, ''))
          .filter((t) => t.length >= 3 && t.toLowerCase() !== 'dr'),
      ),
    ];
    // The list must hold real names: an empty or mangled one would let every line pass.
    expect(tokens.length).toBeGreaterThanOrEqual(5);
    const mentions = (text: string): string[] => tokens.filter((t) => new RegExp(`(^|[^\\p{L}])${t}([^\\p{L}]|$)`, 'iu').test(text));
    expect(mentions(`Could you put me through to ${tokens[0]}, please?`)).toEqual([tokens[0]]);

    const offenders: string[] = [];
    for (const script of CALL_SCRIPTS) for (const line of script.lines) if (mentions(line).length > 0) offenders.push(`${script.key}: ${line}`);
    expect(offenders).toEqual([]);
    // The invented callers are not them either, since their names go into the lines.
    for (const c of NEW_CALLERS) expect(mentions(`${c.first_name} ${c.last_name}`)).toEqual([]);
  });

  it('holds the scripts of the contract, each of which asks for nothing it cannot say', () => {
    const keys = (direction: 'inbound' | 'outbound'): string[] => CALL_SCRIPTS.filter((s) => s.direction === direction).map((s) => s.key);
    expect(keys('inbound')).toEqual(['reschedule', 'reschedule_es', 'new_patient', 'billing', 'emergency', 'person', 'voicemail']);
    expect(keys('outbound')).toEqual(['recall_yes', 'recall_later', 'stop_calls']);
    expect(CALL_SCRIPTS.find((s) => s.key === 'reschedule_es')?.lang).toBe('es');
    expect(NEW_CALLERS.length).toBeGreaterThanOrEqual(3);
    // Lines that ask for someone ask for "a person".
    expect(CALL_SCRIPTS.find((s) => s.key === 'person')?.lines.some((l) => /\ba person\b/i.test(l))).toBe(true);
    for (const s of CALL_SCRIPTS) {
      expect(s.lines.length).toBeGreaterThan(0);
      for (const line of s.lines) {
        expect(line.trim()).toBe(line);
        expect(line.length).toBeGreaterThan(0);
        expect(line.length).toBeLessThanOrEqual(1600);
        expect(line.match(/\{[a-z_]+\}/g)?.every((p) => ['{first_name}', '{last_name}', '{dob}'].includes(p)) ?? true).toBe(true);
      }
    }
    expect(scriptByKey('recall_yes', 'inbound')).toBeNull();
    expect(scriptByKey('nope', 'inbound')).toBeNull();
  });
});

describe('the log of a scripted call', () => {
  it('carries call ids, states and error classes, never a number, a name or turn text', async () => {
    // The app side: a receiver that accepts every webhook.
    const posted: string[] = [];
    const receiver = createServer((req, res) => {
      req.on('data', () => undefined);
      req.on('end', () => {
        posted.push(req.url ?? '');
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/webhooks`;

    const lines: string[] = [];
    const log = pino({ level: 'debug' }, { write: (chunk: string) => void lines.push(chunk) });
    const secrets = { MOCK_VOICE_API_KEY: 'a'.repeat(40), MOCK_VOICE_WEBHOOK_SECRET: 'b'.repeat(40) };
    const parsed = parseMocksEnv({ MOCKS_DATA_DIR: 'unused', MOCKS_ADMIN_TOKEN: 'c'.repeat(40), MOCKS_APP_WEBHOOK_BASE: base });
    if (!parsed.ok) throw new Error('env');
    const store = openMocksStore(':memory:');
    clock = T0;
    setClockForTests(() => clock);
    const app = await buildMocksApp({ env: parsed.env, store, modules: [fixture, createVoiceModule({ pollMs: 10, retryDelaysMs: [25] })], tokens: {}, secrets, log });
    const ctx = createMockContext({ env: parsed.env, store, log, secrets }, Object.keys(secrets));
    try {
      const script = scriptByKey('reschedule', 'inbound') as NonNullable<ReturnType<typeof scriptByKey>>;
      const spoken = expandLines(script, PATIENT);
      const { id } = simulateInboundCall(ctx, { from: PATIENT_PHONE, script: 'reschedule', patient_id: 'pat_1' });
      const agentLines: string[] = [];
      const sayOverHttp = async (text: string): Promise<void> => {
        agentLines.push(text);
        const res = await app.inject({ method: 'POST', url: `/voice/v1/calls/${id}/say`, headers: { authorization: `Bearer ${secrets.MOCK_VOICE_API_KEY}` }, payload: { text } });
        expect(res.statusCode).toBe(200);
      };
      await sayOverHttp('Thanks for calling Test Dental, how can I help you today?');
      for (const _line of spoken) {
        clock += DELAY;
        advanceCalls(ctx);
        await sayOverHttp('Understood, give me a moment while I look that up for you.');
      }
      clock += DELAY;
      advanceCalls(ctx);
      expect(listMockCalls(ctx)[0]).toMatchObject({ id, state: 'ended' });
      // Every event reaches the app before the log is read.
      await vi.waitFor(() => expect(posted.length).toBeGreaterThanOrEqual(spoken.length + 3), { timeout: 5000, interval: 10 });

      const text = lines.join('');
      expect(lines.length).toBeGreaterThan(5);
      // Something is logged about the call, by id and state...
      expect(text).toContain(id);
      expect(text).toContain('call state');
      // ...and none of what was said or who said it.
      const forbidden = [PATIENT_PHONE, PATIENT_PHONE.slice(1), PATIENT_PHONE.slice(-7), PRACTICE_PHONE, PRACTICE_PHONE.slice(1), PATIENT.first_name, PATIENT.last_name, '1987', ...spoken, ...agentLines];
      for (const secret of forbidden) expect(text.includes(secret), `the log must not contain "${secret.slice(0, 20)}"`).toBe(false);
    } finally {
      await app.close();
      store.close();
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });
});
