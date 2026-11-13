import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockVoiceEvent } from '../../integrations/contracts/mockVoice.js';
import type { Patient, Practice } from '../../integrations/contracts/pms.js';
import type { MockModule } from '../app.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { createMessagingModule, listMockMessages, listOutbox } from '../messaging/module.js';
import { listVoiceOutbox } from '../messaging/outbox.js';
import { getDesk, listCallees, listMockCalls, type MockCall } from '../voice/calls.js';
import { createVoiceModule } from '../voice/module.js';
import type { CallsView } from './callPage.js';
import { simModule } from './routes.js';

// Invented numbers and names. The practice's number and the patients' sit in the fictional pool (+1 area 602/480/623/520,
// 55501xx) that a new caller draws from.
const PRACTICE_PHONE = '+16025550100';
const TESSA_PHONE = '+16025550142';
const TESSA = 'pat_1';
const NO_PHONE = 'pat_nophone';
const POOL = ['602', '480', '623', '520'].flatMap((area) => Array.from({ length: 100 }, (_, n) => `+1${area}55501${String(n).padStart(2, '0')}`));
/** With `fillPool`, these two are the only pool numbers no patient holds and the practice does not use. */
const FREE_NUMBERS = ['+16235550177', '+15205550133'];

const patient = (id: string, first: string, last: string, phone: string | null): Patient =>
  ({ id, first_name: first, last_name: last, date_of_birth: '1987-03-04', phone }) as Patient;

function fixture(fillPool: boolean): MockModule {
  return {
    name: 'fixture',
    register(_app, ctx) {
      const practice: Practice = { name: 'Test Dental', time_zone: 'America/Phoenix', phone: PRACTICE_PHONE, email: 'frontdesk@example.com', address: { line1: '1 Test Way', city: 'Phoenix', state: 'AZ', zip: '85016' } };
      ctx.store.put('practice', 'practice', practice);
      ctx.store.put('patient', TESSA, patient(TESSA, 'Tessa', 'Brandt', TESSA_PHONE));
      ctx.store.put('patient', NO_PHONE, patient(NO_PHONE, 'Nolan', 'Sparrow', null));
      if (fillPool) {
        for (const phone of POOL) {
          if (phone === TESSA_PHONE || phone === PRACTICE_PHONE || FREE_NUMBERS.includes(phone)) continue;
          ctx.store.put('patient', `pat_${phone.slice(-9)}`, patient(`pat_${phone.slice(-9)}`, 'Pool', 'Holder', phone));
        }
      }
    },
  };
}

// A node:http server stands in for the app's voice webhook and keeps what it was sent.
interface Receiver {
  base: string;
  events: MockVoiceEvent[];
  close(): Promise<void>;
}
async function startReceiver(): Promise<Receiver> {
  const events: MockVoiceEvent[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      events.push(MockVoiceEvent.parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}/webhooks`, events, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const running: RunningMocks[] = [];
const receivers: Receiver[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const r of receivers.splice(0)) await r.close();
});

interface Sim {
  m: RunningMocks;
  receiver: Receiver;
  token: string;
  api<R = unknown>(path: string, init?: { method?: string; body?: unknown; token?: string | null }): Promise<{ status: number; body: R }>;
  /** The practice's agent answers a ringing call, as the app would through the provider's API. */
  agentSays(callId: string, text: string): Promise<void>;
  /** The newest call, as the provider holds it. */
  newest(): MockCall;
}

async function boot(opts: { fillPool?: boolean; voice?: boolean } = {}): Promise<Sim> {
  const receiver = await startReceiver();
  receivers.push(receiver);
  const modules: MockModule[] = [fixture(opts.fillPool ?? false), createMessagingModule({ retryDelaysMs: [25, 25], pollMs: 10 })];
  if (opts.voice !== false) modules.push(createVoiceModule({ pollMs: 20, retryDelaysMs: [25, 25] }));
  modules.push(simModule);
  const m = await startMocks({ modules, env: { MOCKS_APP_WEBHOOK_BASE: receiver.base } });
  running.push(m);
  const token = m.ctx.secret('MOCKS_SIMULATOR_TOKEN');
  const self: Sim = {
    m,
    receiver,
    token,
    async api(path, init = {}) {
      const headers: Record<string, string> = {};
      if (init.token !== null) headers.authorization = `Bearer ${init.token ?? token}`;
      if (init.body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(`${m.url}/sim/api${path}`, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
      const text = await res.text();
      return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as never };
    },
    async agentSays(callId, text) {
      const res = await fetch(`${m.url}/voice/v1/calls/${callId}/say`, {
        method: 'POST',
        headers: { authorization: `Bearer ${m.ctx.secret('MOCK_VOICE_API_KEY')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      expect(res.status, 'the agent speaks').toBe(200);
    },
    newest() {
      const call = listMockCalls(m.ctx)[0];
      if (!call) throw new Error('no call yet');
      return call;
    },
  };
  return self;
}

const waitFor = (fn: () => void): Promise<void> => vi.waitFor(fn, { timeout: 5000, interval: 10 });
const placeCall = async (s: Sim, body: unknown = { patient_id: TESSA }): Promise<string> => {
  const res = await s.api<{ id: string }>('/voice/inbound', { method: 'POST', body });
  expect(res.status, 'POST /voice/inbound').toBe(200);
  return res.body.id;
};

describe('the simulator’s voice routes', () => {
  it('the page sends FD-17’s CSP and its API needs the simulator token', async () => {
    const s = await boot();
    const id = await placeCall(s);

    // The page needs no token and carries none, and its four security headers are the other pages' exactly.
    const policy = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";
    const sim = await fetch(`${s.m.url}/sim`);
    const page = await fetch(`${s.m.url}/sim/call`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/^text\/html/);
    expect(page.headers.get('content-security-policy')).toBe(policy);
    for (const header of ['content-security-policy', 'cache-control', 'x-content-type-options', 'referrer-policy', 'content-type']) {
      expect(page.headers.get(header), header).toBe(sim.headers.get(header));
      expect(page.headers.get(header), `${header} is set`).not.toBeNull();
    }
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await page.text();
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain('href="/sim/call"');
    for (const secret of [s.token, s.m.adminToken, s.m.ctx.secret('MOCK_VOICE_API_KEY'), s.m.ctx.secret('MOCK_VOICE_WEBHOOK_SECRET')]) {
      expect(html.includes(secret), 'the page holds no secret').toBe(false);
    }

    // Every route under /sim/api/voice/ answers 401 to no token, a wrong one, the admin token and the provider's key.
    const routes: [string, string, unknown?][] = [
      ['GET', '/voice/calls'],
      ['POST', '/voice/inbound', { patient_id: TESSA }],
      ['POST', `/voice/calls/${id}/caller`, { text: 'Hello.' }],
      ['POST', `/voice/calls/${id}/hangup`, {}],
      ['POST', `/voice/calls/${id}/answer`, { as: 'person' }],
      ['GET', '/voice/desk'],
      ['POST', '/voice/desk', { state: 'busy' }],
      ['GET', '/voice/callees'],
      ['POST', '/voice/callees', { phone: TESSA_PHONE, mode: 'busy' }],
      ['GET', '/voice/scripts'],
    ];
    for (const [method, path, body] of routes) {
      for (const token of [null, 'wrong-token', `${s.token}x`, '', s.m.adminToken, s.m.ctx.secret('MOCK_VOICE_API_KEY')]) {
        const res = await s.api(path, { method, body, token });
        expect(res.status, `${method} ${path} with ${token === null ? 'no token' : 'a wrong token'}`).toBe(401);
      }
    }
    // The refusals changed nothing: one call, no turn, the desk free, no callee, nothing queued but the call's own event.
    expect(listMockCalls(s.m.ctx)).toHaveLength(1);
    expect(s.newest().turns).toEqual([]);
    expect(s.newest().state).toBe('ringing');
    expect(getDesk(s.m.ctx)).toBe('free');
    expect(listCallees(s.m.ctx)).toEqual([]);
    // And the right token gets through.
    for (const [method, path] of routes.filter(([m]) => m === 'GET')) expect((await s.api(path, { method })).status, path).toBe(200);
  });

  it('the sim paths refuse a 1,601-character SMS or turn and queue nothing', async () => {
    const s = await boot();
    const id = await placeCall(s);
    await s.agentSays(id, 'Hello.');
    const before = {
      voice: listVoiceOutbox(s.m.ctx).length,
      sms: listOutbox(s.m.ctx).length,
      messages: listMockMessages(s.m.ctx, { channel: 'sms' }).length,
      turns: s.newest().turns.length,
    };
    const long = 'x'.repeat(1601);

    const turn = await s.api(`/voice/calls/${id}/caller`, { method: 'POST', body: { text: long } });
    expect([turn.status, turn.body]).toEqual([400, { error: 'invalid_request', fields: ['text'] }]);
    const sms = await s.api('/sms', { method: 'POST', body: { from: TESSA_PHONE, body: long } });
    expect(sms.status).toBe(400);
    expect(sms.body).toMatchObject({ error: 'invalid_request', fields: ['body'] });

    expect(listVoiceOutbox(s.m.ctx)).toHaveLength(before.voice);
    expect(listOutbox(s.m.ctx)).toHaveLength(before.sms);
    expect(listMockMessages(s.m.ctx, { channel: 'sms' })).toHaveLength(before.messages);
    expect(s.newest().turns).toHaveLength(before.turns);
    // Nothing reaches the app either: only the call's own events (the incoming call and its answer) were posted.
    await waitFor(() => expect(s.receiver.events.length).toBeGreaterThan(0));
    expect(JSON.stringify(s.receiver.events)).not.toContain(long);

    // 1,600 exactly goes through, on both.
    expect((await s.api(`/voice/calls/${id}/caller`, { method: 'POST', body: { text: 'y'.repeat(1600) } })).status).toBe(200);
    expect((await s.api('/sms', { method: 'POST', body: { from: TESSA_PHONE, body: 'y'.repeat(1600) } })).status).toBe(200);
    expect(listVoiceOutbox(s.m.ctx)).toHaveLength(before.voice + 1);
    expect(listOutbox(s.m.ctx)).toHaveLength(before.sms + 1);
    expect(s.newest().turns).toHaveLength(before.turns + 1);
  });

  it('the simulator boots and serves its pages without the voice module', async () => {
    const s = await boot({ voice: false });
    const page = await fetch(`${s.m.url}/sim/call`);
    expect(page.status).toBe(200);
    expect((await fetch(`${s.m.url}/sim`)).status).toBe(200);
    expect((await fetch(`${s.m.url}/sim/book`)).status).toBe(200);
    expect(await s.api('/voice/calls')).toEqual({ status: 200, body: { calls: [], poll_ms: 5000 } });
    expect(await s.api('/voice/desk')).toEqual({ status: 200, body: { state: 'free' } });
    expect(await s.api('/voice/callees')).toEqual({ status: 200, body: { callees: [] } });
    expect((await s.api('/voice/scripts')).status).toBe(200);
  });

  it('places an inbound call as a patient with that patient’s number, and never takes a number from the page', async () => {
    const s = await boot();
    const id = await placeCall(s, { patient_id: TESSA, script: 'reschedule' });
    expect(s.newest()).toMatchObject({ id, direction: 'inbound', from: TESSA_PHONE, to: PRACTICE_PHONE, patient_id: TESSA, script: 'reschedule', state: 'ringing' });
    // The app is told about it, in order, after the poll posts it.
    await waitFor(() => expect(s.receiver.events.map((e) => e.type)).toEqual(['voice.call.incoming']));
    expect(s.receiver.events[0]).toMatchObject({ call_id: id, from: TESSA_PHONE, to: PRACTICE_PHONE, desk: 'free' });

    const refused: [unknown, number, unknown][] = [
      [{ patient_id: 'pat_missing' }, 404, { error: 'not_found' }],
      [{ patient_id: NO_PHONE }, 409, { error: 'no_phone' }],
      [{ from: '+16025550177' }, 400, { error: 'invalid_request', fields: ['$'] }],
      [{ patient_id: TESSA, from: '+16025550177' }, 400, { error: 'invalid_request', fields: ['$'] }],
      [{ script: 'no_such_script' }, 400, { error: 'invalid_request', fields: ['script'] }],
      [{ script: 'recall_yes' }, 400, { error: 'invalid_request', fields: ['script'] }],
      [{ patient_id: 7 }, 400, { error: 'invalid_request', fields: ['patient_id'] }],
    ];
    for (const [body, status, answer] of refused) {
      const res = await s.api('/voice/inbound', { method: 'POST', body });
      expect([res.status, res.body], JSON.stringify(Object.keys(body as object))).toEqual([status, answer]);
    }
    expect(listMockCalls(s.m.ctx)).toHaveLength(1);
  });

  it('gives a new caller a fictional number that is no patient’s and not the practice’s', async () => {
    // Every pool number but two is a patient's or the practice's, so any other pick is caught at once.
    const s = await boot({ fillPool: true });
    const numbers: string[] = [];
    for (let i = 0; i < 12; i++) {
      const id = await placeCall(s, {});
      const call = listMockCalls(s.m.ctx).find((c) => c.id === id) as MockCall;
      numbers.push(call.from);
      expect(call.patient_id).toBeNull();
      expect((await s.api(`/voice/calls/${id}/hangup`, { method: 'POST', body: {} })).status).toBe(200);
    }
    expect(numbers.every((n) => FREE_NUMBERS.includes(n)), 'only a number nobody holds').toBe(true);
    expect(numbers).not.toContain(PRACTICE_PHONE);
    expect(numbers).not.toContain(TESSA_PHONE);
  });

  it('lets the caller speak and hang up, with the provider’s refusals', async () => {
    const s = await boot();
    const id = await placeCall(s);

    // A caller turn needs the agent on the line.
    const early = await s.api(`/voice/calls/${id}/caller`, { method: 'POST', body: { text: 'Hello?' } });
    expect([early.status, early.body]).toEqual([409, { error: 'not_in_progress' }]);
    await s.agentSays(id, 'Atlantic Dental, how can I help?');
    const spoke = await s.api<{ id: string }>(`/voice/calls/${id}/caller`, { method: 'POST', body: { text: 'I need to move my visit.' } });
    expect(spoke.status).toBe(200);
    expect(spoke.body.id).toMatch(/^turn_/);
    // The poll posts it to the app: the call's events arrive in the order they happened.
    await waitFor(() => expect(s.receiver.events.map((e) => e.type)).toEqual(['voice.call.incoming', 'voice.call.status', 'voice.call.turn']));
    expect(s.receiver.events[2]).toMatchObject({ call_id: id, turn_id: spoke.body.id, text: 'I need to move my visit.', voicemail: false });

    for (const bad of [{}, { text: '' }, { text: '   ' }, { text: 7 }, { text: 'Hi.', extra: 1 }]) {
      const res = await s.api(`/voice/calls/${id}/caller`, { method: 'POST', body: bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.body).toMatchObject({ error: 'invalid_request' });
    }
    expect((await s.api('/voice/calls/call_missing/caller', { method: 'POST', body: { text: 'Hi.' } })).status).toBe(404);

    expect(await s.api(`/voice/calls/${id}/hangup`, { method: 'POST', body: {} })).toEqual({ status: 200, body: { ok: true } });
    expect(s.newest()).toMatchObject({ state: 'ended', hung_up_by: 'caller' });
    expect((await s.api(`/voice/calls/${id}/hangup`, { method: 'POST', body: {} })).status).toBe(409);
    expect((await s.api('/voice/calls/call_missing/hangup', { method: 'POST', body: {} })).status).toBe(404);
  });

  it('answers a call the practice places, as a person, the machine or a decline', async () => {
    const s = await boot();
    const dial = async (): Promise<string> => {
      const res = await fetch(`${s.m.url}/voice/v1/calls`, {
        method: 'POST',
        headers: { authorization: `Bearer ${s.m.ctx.secret('MOCK_VOICE_API_KEY')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: PRACTICE_PHONE, to: TESSA_PHONE, say: 'Hello, this is Test Dental.' }),
      });
      expect(res.status).toBe(202);
      return ((await res.json()) as { id: string }).id;
    };
    const calls = async (): Promise<CallsView> => {
      const res = await s.api<CallsView>('/voice/calls');
      expect(res.status, 'GET /voice/calls').toBe(200);
      return res.body;
    };

    const first = await dial();
    // It rings, waits for a choice, and the page's list says so, with the three ways to take it.
    await waitFor(async () => expect((await calls()).calls.find((c) => c.id === first)?.choices?.map((x) => x.as)).toEqual(['person', 'machine', 'decline']));
    for (const bad of [{ as: 'maybe' }, { as: 'person', script: 'reschedule' }, { as: 'person', extra: 1 }, {}]) {
      const res = await s.api(`/voice/calls/${first}/answer`, { method: 'POST', body: bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    // For one poll the call rings before it waits for a choice, and an answer then is 409: the page tries again.
    await waitFor(async () => expect(await s.api(`/voice/calls/${first}/answer`, { method: 'POST', body: { as: 'person' } })).toEqual({ status: 200, body: { ok: true } }));
    expect(listMockCalls(s.m.ctx).find((c) => c.id === first)).toMatchObject({ state: 'in_progress', answered_by: 'person' });
    expect((await calls()).calls.find((c) => c.id === first)).toMatchObject({ choices: null, can_speak: true, chip: { text: 'On the call' } });
    // The practice's opening is the first thing the person hears, on the left.
    expect((await calls()).calls.find((c) => c.id === first)?.turns[0]).toMatchObject({ side: 'practice', text: 'Hello, this is Test Dental.' });
    expect((await s.api(`/voice/calls/${first}/answer`, { method: 'POST', body: { as: 'machine' } })).status).toBe(409);
    expect((await s.api('/voice/calls/call_missing/answer', { method: 'POST', body: { as: 'person' } })).status).toBe(404);

    const second = await dial();
    await waitFor(async () => expect((await calls()).calls.find((c) => c.id === second)?.choices).not.toBeNull());
    await waitFor(async () => expect((await s.api(`/voice/calls/${second}/answer`, { method: 'POST', body: { as: 'decline' } })).status).toBe(200));
    expect(listMockCalls(s.m.ctx).find((c) => c.id === second)).toMatchObject({ state: 'ended', end_reason: 'busy' });
  });

  it('sets the front desk and the callees the next calls read, and lists the scripts without their lines', async () => {
    const s = await boot();
    expect(await s.api('/voice/desk', { method: 'POST', body: { state: 'busy' } })).toEqual({ status: 200, body: { state: 'busy' } });
    expect(await s.api('/voice/desk')).toEqual({ status: 200, body: { state: 'busy' } });
    expect(getDesk(s.m.ctx)).toBe('busy');
    const id = await placeCall(s);
    expect(s.newest()).toMatchObject({ id, desk: 'busy' });
    await waitFor(() => expect(s.receiver.events[0]).toMatchObject({ type: 'voice.call.incoming', desk: 'busy' }));

    const badDesk = await s.api('/voice/desk', { method: 'POST', body: { state: 'asleep' } });
    expect([badDesk.status, badDesk.body]).toEqual([400, { error: 'invalid_request', fields: ['state'] }]);
    expect(getDesk(s.m.ctx)).toBe('busy');

    expect((await s.api('/voice/callees', { method: 'POST', body: { phone: TESSA_PHONE, mode: 'no_answer', script: 'recall_later' } })).status).toBe(200);
    expect(await s.api('/voice/callees')).toEqual({ status: 200, body: { callees: [{ phone: TESSA_PHONE, mode: 'no_answer', script: 'recall_later' }] } });
    for (const [body, fields] of [
      [{ phone: 'not-a-number', mode: 'busy' }, ['phone']],
      [{ phone: TESSA_PHONE, mode: 'maybe' }, ['mode']],
      [{ phone: TESSA_PHONE, mode: 'person', script: 'reschedule' }, ['script']],
    ] as const) {
      const res = await s.api('/voice/callees', { method: 'POST', body });
      expect([res.status, res.body]).toEqual([400, { error: 'invalid_request', fields }]);
    }
    expect(listCallees(s.m.ctx)).toEqual([{ phone: TESSA_PHONE, mode: 'no_answer', script: 'recall_later' }]);

    const scripts = await s.api<{ scripts: Record<string, unknown>[] }>('/voice/scripts');
    expect(scripts.status).toBe(200);
    expect(scripts.body.scripts.map((x) => [x.key, x.direction, x.lang])).toEqual([
      ['reschedule', 'inbound', 'en'],
      ['reschedule_es', 'inbound', 'es'],
      ['new_patient', 'inbound', 'en'],
      ['billing', 'inbound', 'en'],
      ['emergency', 'inbound', 'en'],
      ['person', 'inbound', 'en'],
      ['voicemail', 'inbound', 'en'],
      ['recall_yes', 'outbound', 'en'],
      ['recall_later', 'outbound', 'en'],
      ['stop_calls', 'outbound', 'en'],
    ]);
    expect(scripts.body.scripts.every((x) => Object.keys(x).sort().join() === 'direction,key,lang')).toBe(true);
    expect(JSON.stringify(scripts.body)).not.toContain('cleaning');
  });

  it('shows each call shaped for the page: name, chip, sides and the poll interval', async () => {
    const s = await boot();
    expect(((await s.api<CallsView>('/voice/calls')).body.poll_ms)).toBe(5000);
    const id = await placeCall(s);
    await s.agentSays(id, 'Atlantic Dental, how can I help?');
    await s.api(`/voice/calls/${id}/caller`, { method: 'POST', body: { text: 'Hi there.' } });

    const live = (await s.api<CallsView>('/voice/calls')).body;
    expect(live.poll_ms).toBe(1000);
    expect(live.calls[0]).toMatchObject({
      id,
      direction: 'inbound',
      party: TESSA_PHONE,
      patient_name: 'Tessa Brandt',
      chip: { text: 'On the call', tone: 'live', pulse: false },
      live: true,
      can_speak: true,
      choices: null,
    });
    expect(live.calls[0]?.turns.map((t) => [t.side, t.text])).toEqual([['practice', 'Atlantic Dental, how can I help?'], ['caller', 'Hi there.']]);
    // The provider's own bookkeeping is not shown.
    expect(JSON.stringify(live)).not.toContain('"run"');
    expect(JSON.stringify(live)).not.toContain('desk_ms');

    await s.api(`/voice/calls/${id}/hangup`, { method: 'POST', body: {} });
    const ended = (await s.api<CallsView>('/voice/calls')).body;
    expect(ended.poll_ms).toBe(5000);
    expect(ended.calls[0]).toMatchObject({ live: false, can_speak: false, chip: { tone: 'ended' } });
    expect(ended.calls[0]?.chip.text).toMatch(/^Ended · \d+:\d{2}$/);
  });
});
