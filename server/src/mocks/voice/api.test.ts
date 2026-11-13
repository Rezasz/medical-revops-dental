import { afterEach, describe, expect, it } from 'vitest';
import { VoiceDialResponse, VoiceSayResponse } from '../../integrations/contracts/mockVoice.js';
import type { Patient, Practice } from '../../integrations/contracts/pms.js';
import type { MockContext, MockModule } from '../app.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { createMessagingModule, listOutbox } from '../messaging/module.js';
import { listVoiceOutbox } from '../messaging/outbox.js';
import { advanceCalls, listMockCalls, setCallee, simulateInboundCall, type MockCall } from './calls.js';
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

async function setup(): Promise<{ m: RunningMocks; ctx: MockContext; key: string }> {
  // The module's own poll is set far out: each test moves a call on by hand.
  const m = await startMocks({ modules: [fixture, createMessagingModule(), createVoiceModule({ pollMs: 3_600_000 })] });
  open.push(m);
  return { m, ctx: m.ctx, key: m.ctx.secret('MOCK_VOICE_API_KEY') };
}

function api(m: RunningMocks, method: string, path: string, key: string | null, body?: unknown, raw?: string): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key !== null) headers.authorization = `Bearer ${key}`;
  const sent = method === 'GET' ? undefined : (raw ?? (body === undefined ? undefined : JSON.stringify(body)));
  return fetch(`${m.url}${path}`, { method, headers, body: sent });
}

const DIAL = { from: PRACTICE_PHONE, to: PATIENT_PHONE, say: 'Hello, this is Test Dental.' };

describe('the provider API', () => {
  it('needs the voice key', async () => {
    const { m, ctx, key } = await setup();
    const call = simulateInboundCall(ctx, { from: PATIENT_PHONE });
    const routes: [string, string, unknown][] = [
      ['GET', '/voice/v1/account', undefined],
      ['POST', '/voice/v1/calls', DIAL],
      ['POST', `/voice/v1/calls/${call.id}/say`, { text: 'Hello.' }],
      ['POST', `/voice/v1/calls/${call.id}/forward`, {}],
      ['POST', `/voice/v1/calls/${call.id}/hangup`, {}],
    ];
    const wrong = [null, 'not-the-key', m.ctx.secret('MOCK_SMS_API_KEY'), m.ctx.secret('MOCK_EMAIL_API_KEY'), m.ctx.secret('MOCK_VOICE_WEBHOOK_SECRET'), m.adminToken];
    for (const [method, path, body] of routes) {
      for (const other of wrong) {
        const res = await api(m, method, path, other, body);
        expect(res.status, `${method} ${path} with ${other === null ? 'no key' : 'another key'}`).toBe(401);
      }
      // A body that is not JSON is not parsed for a caller without the key either.
      expect((await api(m, method, path, null, undefined, '{"say": ')).status).toBe(401);
    }
    // Nothing happened: the inbound call is as it was, and no second call exists.
    expect(listMockCalls(ctx)).toHaveLength(1);
    expect(listMockCalls(ctx)[0]).toMatchObject({ state: 'ringing', turns: [] });
    expect(listVoiceOutbox(ctx)).toHaveLength(1);

    expect(await (await api(m, 'GET', '/voice/v1/account', key)).json()).toEqual({ ok: true });
    // The voice key opens nothing else: the other providers and the admin paths have their own.
    expect((await api(m, 'GET', '/sms/v1/account', key)).status).toBe(401);
    expect((await api(m, 'GET', '/admin/voice/calls', key)).status).toBe(401);
  });

  it('answers a bad request with 400 and field names only', async () => {
    const { m, ctx, key } = await setup();
    const bad = await api(m, 'POST', '/voice/v1/calls', key, { from: 'not-a-number', to: PATIENT_PHONE, say: '', surprise: 1 });
    expect(bad.status).toBe(400);
    const text = await bad.text();
    const body = JSON.parse(text) as { error: string; fields: string[] };
    expect(body.error).toBe('invalid_request');
    expect(body.fields.sort()).toEqual(['$', 'from', 'say']);
    expect(text).not.toContain('not-a-number');
    expect(text).not.toContain(PATIENT_PHONE);
    expect((await api(m, 'POST', '/voice/v1/calls', key, undefined, '{"say": ')).status).toBe(400);
    expect((await api(m, 'POST', '/voice/v1/calls', key, ['not', 'an', 'object'])).status).toBe(400);
    const say = simulateInboundCall(ctx, { from: PATIENT_PHONE });
    const noText = await api(m, 'POST', `/voice/v1/calls/${say.id}/say`, key, { text: '   ' });
    expect(noText.status).toBe(400);
    expect(await noText.json()).toEqual({ error: 'invalid_request', fields: ['text'] });
    // Nothing was dialled or said.
    expect(listMockCalls(ctx)).toHaveLength(1);
    expect(listMockCalls(ctx)[0]?.turns).toEqual([]);
  });

  it('dials, speaks, forwards and hangs up in the contract\'s shapes', async () => {
    const { m, ctx, key } = await setup();
    setCallee(ctx, PATIENT_PHONE, 'person');
    const dialled = await api(m, 'POST', '/voice/v1/calls', key, { ...DIAL, client_ref: 'recall-1' });
    expect(dialled.status).toBe(202);
    const { id } = VoiceDialResponse.parse(await dialled.json());
    // Dialling again with the reference gives the same call.
    const again = VoiceDialResponse.parse(await (await api(m, 'POST', '/voice/v1/calls', key, { ...DIAL, client_ref: 'recall-1' })).json());
    expect(again.id).toBe(id);
    expect(listMockCalls(ctx)).toHaveLength(1);
    advanceCalls(ctx);
    advanceCalls(ctx);
    expect((listMockCalls(ctx)[0] as MockCall).answered_by).toBe('person');

    const spoken = await api(m, 'POST', `/voice/v1/calls/${id}/say`, key, { text: 'One moment.', client_ref: 's1' });
    expect(spoken.status).toBe(200);
    const turn = VoiceSayResponse.parse(await spoken.json());
    expect(VoiceSayResponse.parse(await (await api(m, 'POST', `/voice/v1/calls/${id}/say`, key, { text: 'One moment.', client_ref: 's1' })).json()).id).toBe(turn.id);
    expect((listMockCalls(ctx)[0] as MockCall).turns).toHaveLength(2);

    // An outbound call is not forwarded; an unknown call is 404; an ended one 409, each with the code.
    const forward = await api(m, 'POST', `/voice/v1/calls/${id}/forward`, key, {});
    expect([forward.status, await forward.json()]).toEqual([409, { error: 'not_in_progress' }]);
    const hangup = await api(m, 'POST', `/voice/v1/calls/${id}/hangup`, key, {});
    expect(hangup.status).toBe(200);
    expect(listMockCalls(ctx)[0]).toMatchObject({ state: 'ended', hung_up_by: 'practice' });
    const ended = await api(m, 'POST', `/voice/v1/calls/${id}/say`, key, { text: 'Hello?' });
    expect([ended.status, await ended.json()]).toEqual([409, { error: 'not_in_progress' }]);
    const missing = await api(m, 'POST', '/voice/v1/calls/call_missing/say', key, { text: 'Hello?' });
    expect([missing.status, await missing.json()]).toEqual([404, { error: 'not_found' }]);
    expect((await api(m, 'POST', '/voice/v1/calls/call_missing/hangup', key, {})).status).toBe(404);

    // An inbound call: the first say answers it, and a forward puts it through.
    const inbound = simulateInboundCall(ctx, { from: PATIENT_PHONE });
    expect((await api(m, 'POST', `/voice/v1/calls/${inbound.id}/forward`, key, {})).status).toBe(200);
    expect(listMockCalls(ctx)[0]).toMatchObject({ id: inbound.id, state: 'ringing', answered_by: null });
  });

  it('refuses a turn over 1,600 characters and stores and queues nothing', async () => {
    const { m, ctx, key } = await setup();
    const inbound = simulateInboundCall(ctx, { from: PATIENT_PHONE });
    const before = { events: listVoiceOutbox(ctx).length, sms: listOutbox(ctx).length };
    const long = 'x'.repeat(1601);
    for (const [path, body] of [
      ['/voice/v1/calls', { ...DIAL, say: long }],
      [`/voice/v1/calls/${inbound.id}/say`, { text: long }],
    ] as const) {
      const res = await api(m, 'POST', path, key, body);
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).not.toContain('xxxx');
    }
    expect(listMockCalls(ctx)).toHaveLength(1);
    expect(listMockCalls(ctx)[0]).toMatchObject({ state: 'ringing', turns: [] });
    expect(listVoiceOutbox(ctx)).toHaveLength(before.events);
    expect(listOutbox(ctx)).toHaveLength(before.sms);
    // 1,600 exactly is taken.
    expect((await api(m, 'POST', `/voice/v1/calls/${inbound.id}/say`, key, { text: 'y'.repeat(1600) })).status).toBe(200);
  });
});
