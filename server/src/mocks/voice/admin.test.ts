import { afterEach, describe, expect, it } from 'vitest';
import type { Patient, Practice } from '../../integrations/contracts/pms.js';
import type { MockContext, MockModule } from '../app.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { createMessagingModule, listMockMessages, listOutbox } from '../messaging/module.js';
import { listVoiceOutbox } from '../messaging/outbox.js';
import { advanceCalls, getDesk, listCallees, listMockCalls, placeOutboundCall, simulateInboundCall, type MockCall } from './calls.js';
import { createVoiceModule } from './module.js';

const PRACTICE_PHONE = '+16025550100';
const PATIENT_PHONE = '+16025550142';

const fixture: MockModule = {
  name: 'fixture',
  register(_app, ctx) {
    const practice: Practice = { name: 'Test Dental', time_zone: 'America/Phoenix', phone: PRACTICE_PHONE, email: 'frontdesk@example.com', address: { line1: '1 Test Way', city: 'Phoenix', state: 'AZ', zip: '85016' } };
    ctx.store.put('practice', 'practice', practice);
    ctx.store.put('patient', 'pat_1', { id: 'pat_1', first_name: 'Tessa', last_name: 'Brandt', date_of_birth: '1987-03-04', phone: PATIENT_PHONE } as Patient);
  },
};

const open: RunningMocks[] = [];
afterEach(async () => {
  for (const m of open.splice(0)) await m.close();
});

async function setup(): Promise<{ m: RunningMocks; ctx: MockContext }> {
  const m = await startMocks({ modules: [fixture, createMessagingModule(), createVoiceModule({ pollMs: 3_600_000 })] });
  open.push(m);
  return { m, ctx: m.ctx };
}

function admin(m: RunningMocks, method: string, path: string, body?: unknown, token?: string | null): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const bearer = token === undefined ? m.adminToken : token;
  if (bearer !== null) headers.authorization = `Bearer ${bearer}`;
  return fetch(`${m.url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

describe('the voice admin paths', () => {
  it('need the admin token', async () => {
    const { m, ctx } = await setup();
    const call = simulateInboundCall(ctx, { from: PATIENT_PHONE });
    const routes: [string, string, unknown][] = [
      ['GET', '/admin/voice/calls', undefined],
      ['POST', '/admin/voice/inbound', { from: PATIENT_PHONE }],
      ['POST', `/admin/voice/calls/${call.id}/caller`, { text: 'Hello.' }],
      ['POST', `/admin/voice/calls/${call.id}/hangup`, {}],
      ['POST', `/admin/voice/calls/${call.id}/answer`, { as: 'person' }],
      ['POST', '/admin/voice/desk', { state: 'busy' }],
      ['POST', '/admin/voice/callees', { phone: PATIENT_PHONE, mode: 'busy' }],
    ];
    for (const [method, path, body] of routes) {
      for (const token of [null, 'not-the-token', m.ctx.secret('MOCK_VOICE_API_KEY')]) {
        expect((await admin(m, method, path, body, token)).status, `${method} ${path}`).toBe(401);
      }
    }
    expect(listMockCalls(ctx)).toHaveLength(1);
    expect(getDesk(ctx)).toBe('free');
    expect(listCallees(ctx)).toEqual([]);
  });

  it('place a call, speak as the caller, set the desk and the callees, answer and hang up', async () => {
    const { m, ctx } = await setup();
    const placed = await admin(m, 'POST', '/admin/voice/inbound', { from: PATIENT_PHONE, script: 'person', patient_id: 'pat_1' });
    expect(placed.status).toBe(200);
    const { id } = (await placed.json()) as { id: string };
    const listed = (await (await admin(m, 'GET', '/admin/voice/calls')).json()) as { calls: MockCall[] };
    expect(listed.calls).toEqual([expect.objectContaining({ id, state: 'ringing', script: 'person', patient_id: 'pat_1' })]);
    // The provider's private bookkeeping is not shown.
    expect(JSON.stringify(listed)).not.toContain('"run"');
    expect(((await (await admin(m, 'GET', `/admin/voice/calls?party=${encodeURIComponent('+19995550100')}`)).json()) as { calls: unknown[] }).calls).toEqual([]);
    expect(((await (await admin(m, 'GET', `/admin/voice/calls?party=${encodeURIComponent(PATIENT_PHONE)}`)).json()) as { calls: unknown[] }).calls).toHaveLength(1);

    // A caller turn needs the agent on the line.
    const early = await admin(m, 'POST', `/admin/voice/calls/${id}/caller`, { text: 'Hello?' });
    expect([early.status, await early.json()]).toEqual([409, { error: 'not_in_progress' }]);
    const key = m.ctx.secret('MOCK_VOICE_API_KEY');
    await fetch(`${m.url}/voice/v1/calls/${id}/say`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ text: 'Hello.' }) });
    const spoke = await admin(m, 'POST', `/admin/voice/calls/${id}/caller`, { text: 'I need a person.' });
    expect(spoke.status).toBe(200);
    expect(((await spoke.json()) as { id: string }).id).toMatch(/^turn_/);
    expect((await admin(m, 'POST', `/admin/voice/calls/${id}/hangup`, {})).status).toBe(200);
    expect(listMockCalls(ctx)[0]).toMatchObject({ state: 'ended', hung_up_by: 'caller' });
    expect((await admin(m, 'POST', `/admin/voice/calls/${id}/hangup`, {})).status).toBe(409);
    expect((await admin(m, 'POST', '/admin/voice/calls/call_missing/hangup', {})).status).toBe(404);
    expect((await admin(m, 'POST', '/admin/voice/calls/call_missing/caller', { text: 'Hi.' })).status).toBe(404);

    // The desk and the callees are settings the next calls read.
    expect((await admin(m, 'POST', '/admin/voice/desk', { state: 'busy' })).status).toBe(200);
    expect(getDesk(ctx)).toBe('busy');
    expect((await admin(m, 'POST', '/admin/voice/callees', { phone: PATIENT_PHONE, mode: 'no_answer', script: 'recall_later' })).status).toBe(200);
    expect(listCallees(ctx)).toEqual([{ phone: PATIENT_PHONE, mode: 'no_answer', script: 'recall_later' }]);

    // An outbound call the callee is asked about is answered through the admin path.
    await admin(m, 'POST', '/admin/voice/callees', { phone: PATIENT_PHONE, mode: 'ask' });
    const dialled = placeOutboundCall(ctx, { from: PRACTICE_PHONE, to: PATIENT_PHONE, say: 'Hello, this is Test Dental.' });
    advanceCalls(ctx);
    advanceCalls(ctx);
    const answered = await admin(m, 'POST', `/admin/voice/calls/${dialled.id}/answer`, { as: 'person', script: 'recall_yes' });
    expect(answered.status).toBe(200);
    expect(listMockCalls(ctx)[0]).toMatchObject({ id: dialled.id, state: 'in_progress', answered_by: 'person', script: 'recall_yes' });
    expect((await admin(m, 'POST', `/admin/voice/calls/${dialled.id}/answer`, { as: 'machine' })).status).toBe(409);
  });

  it('answer a bad request with 400 and field names only', async () => {
    const { m, ctx } = await setup();
    const cases: [string, unknown, string[]][] = [
      ['/admin/voice/inbound', { from: 'not-a-number' }, ['from']],
      ['/admin/voice/inbound', { from: PATIENT_PHONE, script: 'no_such_script' }, ['script']],
      ['/admin/voice/desk', { state: 'asleep' }, ['state']],
      ['/admin/voice/callees', { phone: PATIENT_PHONE, mode: 'maybe' }, ['mode']],
      ['/admin/voice/callees', { phone: PATIENT_PHONE, mode: 'person', script: 'reschedule' }, ['script']],
    ];
    for (const [path, body, fields] of cases) {
      const res = await admin(m, 'POST', path, body);
      expect(res.status, path).toBe(400);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: 'invalid_request', fields });
      expect(text).not.toContain('not-a-number');
      expect(text).not.toContain('asleep');
    }
    expect((await admin(m, 'POST', '/admin/voice/inbound', { from: PATIENT_PHONE, patient_id: 'pat_missing' })).status).toBe(404);
    expect(listMockCalls(ctx)).toEqual([]);
  });

  it('refuse a 1,601-character SMS or turn and queue nothing', async () => {
    const { m, ctx } = await setup();
    const { id } = simulateInboundCall(ctx, { from: PATIENT_PHONE });
    const key = m.ctx.secret('MOCK_VOICE_API_KEY');
    await fetch(`${m.url}/voice/v1/calls/${id}/say`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ text: 'Hello.' }) });
    const before = { voice: listVoiceOutbox(ctx).length, sms: listOutbox(ctx).length, messages: listMockMessages(ctx, { channel: 'sms' }).length, turns: (listMockCalls(ctx)[0] as MockCall).turns.length };
    const long = 'x'.repeat(1601);

    // The voice turn, and the SMS that FD-15's review (m7) named beside it.
    const turn = await admin(m, 'POST', `/admin/voice/calls/${id}/caller`, { text: long });
    expect(turn.status).toBe(400);
    expect(await turn.json()).toEqual({ error: 'invalid_request', fields: ['text'] });
    const sms = await admin(m, 'POST', '/admin/messaging/sms', { from: PATIENT_PHONE, to: PRACTICE_PHONE, body: long });
    expect(sms.status).toBe(400);
    expect(await sms.json()).toMatchObject({ error: 'invalid_request', fields: ['body'] });

    expect(listVoiceOutbox(ctx)).toHaveLength(before.voice);
    expect(listOutbox(ctx)).toHaveLength(before.sms);
    expect(listMockMessages(ctx, { channel: 'sms' })).toHaveLength(before.messages);
    expect((listMockCalls(ctx)[0] as MockCall).turns).toHaveLength(before.turns);

    // 1,600 exactly goes through, on both.
    expect((await admin(m, 'POST', `/admin/voice/calls/${id}/caller`, { text: 'y'.repeat(1600) })).status).toBe(200);
    expect((await admin(m, 'POST', '/admin/messaging/sms', { from: PATIENT_PHONE, to: PRACTICE_PHONE, body: 'y'.repeat(1600) })).status).toBe(200);
    expect(listVoiceOutbox(ctx)).toHaveLength(before.voice + 1);
    expect(listOutbox(ctx)).toHaveLength(before.sms + 1);
  });
});
