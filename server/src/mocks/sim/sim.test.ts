import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockWebhookEvent } from '../../integrations/contracts/mockProvider.js';
import type { DentrixDataset } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { generateDentrixDataset } from '../dentrix/generate.js';
import { fold } from '../dentrix/insurance.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { createMessagingModule, listMockMessages, listOutbox, simulateInboundEmail, simulateInboundSms, type MockMessage } from '../messaging/module.js';
import type { BookDay } from './book.js';
import { simModule } from './routes.js';

const SEED = 20261110;
const TODAY = '2026-11-10';
const ds: DentrixDataset = generateDentrixDataset({ seed: SEED, today: TODAY });
const PRACTICE_PHONE = ds.practice.phone;
const PRACTICE_EMAIL = ds.practice.email;
const must = <T>(v: T | null | undefined): T => {
  if (v === undefined || v === null) throw new Error('unexpected missing value');
  return v;
};

// A node:http server stands in for the app's webhook routes and keeps what it was sent.
interface Receiver {
  base: string;
  events: MockWebhookEvent[];
  close(): Promise<void>;
}
async function startReceiver(): Promise<Receiver> {
  const events: MockWebhookEvent[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      events.push(MockWebhookEvent.parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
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
  setClockForTests(null);
  for (const r of running.splice(0)) await r.close();
  for (const r of receivers.splice(0)) await r.close();
});

interface Sim {
  m: RunningMocks;
  receiver: Receiver;
  token: string;
  /** A call to the simulator API, with the right token unless `token` says otherwise (null sends none). */
  api<R = unknown>(path: string, init?: { method?: string; body?: unknown; token?: string | null; raw?: string }): Promise<{ status: number; body: R }>;
  /** The messages of one party's thread, oldest first. */
  thread(channel: 'sms' | 'email', party: string): Promise<MockMessage[]>;
  /** The practice sends a patient a message, as the app would through the provider's API. */
  practiceSendsSms(to: string, body: string): Promise<void>;
  practiceSendsEmail(to: string, subject: string, text: string, inReplyTo?: string): Promise<void>;
}

async function boot(env: Record<string, string> = {}): Promise<Sim> {
  setClockForTests(() => Date.parse(`${TODAY}T10:00:00-07:00`));
  const receiver = await startReceiver();
  receivers.push(receiver);
  const m = await startMocks({
    modules: [dentrixModule, createMessagingModule({ retryDelaysMs: [25, 25], pollMs: 10 }), simModule],
    seed: SEED,
    env: { MOCKS_APP_WEBHOOK_BASE: receiver.base, ...env },
  });
  running.push(m);
  const token = m.ctx.secret('MOCKS_SIMULATOR_TOKEN');
  const self: Sim = {
    m,
    receiver,
    token,
    async api(path, init = {}) {
      const headers: Record<string, string> = {};
      if (init.token !== null) headers.authorization = `Bearer ${init.token ?? token}`;
      const raw = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
      if (raw !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(`${m.url}/sim/api${path}`, { method: init.method ?? 'GET', headers, body: raw });
      const text = await res.text();
      return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as never };
    },
    async thread(channel, party) {
      const res = await self.api<{ messages: MockMessage[] }>(`/thread?channel=${channel}&party=${encodeURIComponent(party)}`);
      expect(res.status, `GET /thread ${channel}`).toBe(200);
      return res.body.messages;
    },
    async practiceSendsSms(to, body) {
      const res = await fetch(`${m.url}/sms/v1/messages`, {
        method: 'POST',
        headers: { authorization: `Bearer ${m.ctx.secret('MOCK_SMS_API_KEY')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: PRACTICE_PHONE, to, body }),
      });
      expect(res.status).toBe(202);
    },
    async practiceSendsEmail(to, subject, text, inReplyTo) {
      const res = await fetch(`${m.url}/email/v1/messages`, {
        method: 'POST',
        headers: { authorization: `Bearer ${m.ctx.secret('MOCK_EMAIL_API_KEY')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: PRACTICE_EMAIL, to, subject, text, in_reply_to: inReplyTo }),
      });
      expect(res.status).toBe(202);
    },
  };
  return self;
}

/** A patient with both a phone and an email. */
const patient = (): { id: string; first_name: string; last_name: string; phone: string; email: string } => {
  const p = must(ds.patients.find((x) => x.phone !== null && x.email !== null));
  return { id: p.id, first_name: p.first_name, last_name: p.last_name, phone: must(p.phone), email: must(p.email) };
};

const waitFor = (fn: () => void): Promise<void> => vi.waitFor(fn, { timeout: 5000, interval: 10 });

describe('the simulator API', () => {
  it('the simulator API needs its token (the pages themselves load without it)', async () => {
    const s = await boot();
    const routes: [string, string, unknown?][] = [
      ['GET', '/patients?q=a'],
      ['GET', '/practice'],
      ['POST', '/sms', { from: '+16025550142', body: 'hi' }],
      ['POST', '/email', { from: 'x@example.com', subject: 's', text: 't' }],
      ['GET', '/thread?channel=sms&party=%2B16025550142'],
      ['GET', `/book?date=${TODAY}`],
      ['POST', '/notes/note_001/sign'],
      ['POST', `/patients/${patient().id}/photo-consent`],
    ];
    for (const [method, path, body] of routes) {
      for (const token of [null, 'wrong-token', `${s.token}x`, '']) {
        const res = await s.api(path, { method, body, token });
        expect(res.status, `${method} ${path} with ${token === null ? 'no token' : 'a wrong token'}`).toBe(401);
      }
    }
    // The 401s changed nothing: no message, no signed note, no consent.
    expect(listMockMessages(s.m.ctx, { channel: 'sms' })).toEqual([]);
    expect(s.m.store.get('incomplete_note', 'note_001')).not.toBeNull();
    expect(s.m.store.list<{ title: string }>('document').filter((d) => d.title === 'Photo and marketing consent')).toHaveLength(16);
    // And the right token gets through.
    expect((await s.api('/practice')).status).toBe(200);

    for (const page of ['/sim', '/sim/book']) {
      const res = await fetch(`${s.m.url}${page}`);
      expect(res.status, page).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^text\/html/);
      expect((await res.text()).length).toBeGreaterThan(500);
    }
  });

  it('a simulated message with an empty body or a bad number is refused before it is queued', async () => {
    const s = await boot();
    const ctx = s.m.ctx;
    const good = { from: '+16025550142', to: PRACTICE_PHONE, body: 'Hello' };
    // The functions throw, so nothing reaches the outbox however they are called.
    expect(() => simulateInboundSms(ctx, { ...good, body: '' })).toThrow();
    expect(() => simulateInboundSms(ctx, { ...good, from: '6025550142' })).toThrow();
    expect(() => simulateInboundSms(ctx, { ...good, to: 'frontdesk' })).toThrow();
    expect(() => simulateInboundSms(ctx, { ...good, body: 'x'.repeat(1601) })).toThrow();
    const mail = { from: 'a.patient@example.com', to: PRACTICE_EMAIL, subject: 'Hi', text: 'Hello' };
    expect(() => simulateInboundEmail(ctx, { ...mail, text: '' })).toThrow();
    expect(() => simulateInboundEmail(ctx, { ...mail, subject: '' })).toThrow();
    expect(() => simulateInboundEmail(ctx, { ...mail, from: 'not an address' })).toThrow();

    // Through the API: 400 with the names of the fields, never their values.
    const bad: { status: number; body: { error?: string; fields?: string[] } }[] = [
      await s.api<{ error?: string; fields?: string[] }>('/sms', { method: 'POST', body: { from: '6025550142', body: 'Hello' } }),
      await s.api<{ error?: string; fields?: string[] }>('/sms', { method: 'POST', body: { from: '+16025550142', body: '' } }),
      await s.api<{ error?: string; fields?: string[] }>('/sms', { method: 'POST', body: { from: '+16025550142' } }),
      await s.api<{ error?: string; fields?: string[] }>('/sms', { method: 'POST', raw: '[]' }),
      await s.api<{ error?: string; fields?: string[] }>('/email', { method: 'POST', body: { from: 'nope', subject: '', text: '' } }),
      await s.api<{ error?: string; fields?: string[] }>('/email', { method: 'POST', body: { from: 'a.patient@example.com', subject: 'Hi', text: 'Hello', in_reply_to: 7 } }),
    ];
    expect(bad.map((r) => r.status)).toEqual([400, 400, 400, 400, 400, 400]);
    expect(bad[0]?.body).toEqual({ error: 'invalid_request', fields: ['from'] });
    expect(bad[1]?.body).toEqual({ error: 'invalid_request', fields: ['body'] });
    expect(bad[2]?.body.fields).toEqual(['body']);
    expect(bad[3]?.body.error).toBe('invalid_request');
    expect([...(bad[4]?.body.fields ?? [])].sort()).toEqual(['from', 'subject', 'text']);
    expect(bad[5]?.body.fields).toEqual(['in_reply_to']);
    expect(JSON.stringify(bad)).not.toContain('6025550142');

    expect(listMockMessages(ctx, { channel: 'sms' })).toEqual([]);
    expect(listMockMessages(ctx, { channel: 'email' })).toEqual([]);
    expect(listOutbox(ctx)).toEqual([]);
    expect(s.receiver.events).toEqual([]);
  });

  it("an SMS from the simulator reaches the app's webhook and shows in the thread", async () => {
    const s = await boot();
    const p = patient();
    const practice = await s.api('/practice');
    expect(practice.body).toEqual({ name: 'Atlantic Dental', sms_number: PRACTICE_PHONE, email: PRACTICE_EMAIL, time_zone: 'America/Phoenix' });

    const sent = await s.api<{ id: string }>('/sms', { method: 'POST', body: { from: p.phone, body: 'Can I move my cleaning to Friday?' } });
    expect(sent.status).toBe(200);
    expect(sent.body).toEqual({ id: expect.stringMatching(/^sms_/) });

    await waitFor(() => expect(s.receiver.events).toHaveLength(1));
    expect(s.receiver.events[0]).toMatchObject({ type: 'sms.inbound', id: sent.body.id, from: p.phone, to: PRACTICE_PHONE, body: 'Can I move my cleaning to Friday?' });

    const messages = await s.thread('sms', p.phone);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ id: sent.body.id, channel: 'sms', direction: 'inbound', from: p.phone, to: PRACTICE_PHONE, body: 'Can I move my cleaning to Friday?' });
    // Another party's thread does not show it.
    expect(await s.thread('sms', '+16025550177')).toEqual([]);
  });

  it('the thread shows what the practice sent back', async () => {
    const s = await boot();
    const p = patient();
    const inbound = await s.api<{ id: string }>('/sms', { method: 'POST', body: { from: p.phone, body: 'Are you open Saturday?' } });
    await s.practiceSendsSms(p.phone, 'We are closed on Saturdays.'); // POST /sms/v1/messages, as the app would
    await s.practiceSendsSms('+16025550177', 'A message for someone else.');
    const again = await s.api<{ id: string }>('/sms', { method: 'POST', body: { from: p.phone, body: 'Thanks!' } });

    const messages = await s.thread('sms', p.phone);
    expect(messages.map((m) => [m.direction, m.body])).toEqual([
      ['inbound', 'Are you open Saturday?'],
      ['outbound', 'We are closed on Saturdays.'],
      ['inbound', 'Thanks!'],
    ]);
    expect(messages.map((m) => m.id)[0]).toBe(inbound.body.id);
    expect(messages.map((m) => m.id)[2]).toBe(again.body.id);
    expect(messages[1]).toMatchObject({ from: PRACTICE_PHONE, to: p.phone });
    expect(messages.map((m) => m.seq)).toEqual([...messages.map((m) => m.seq)].sort((a, b) => a - b));

    // A thread is never longer than 200 messages, and keeps the newest.
    for (let i = 0; i < 205; i++) simulateInboundSms(s.m.ctx, { from: p.phone, to: PRACTICE_PHONE, body: `bulk ${i}` });
    const long = await s.thread('sms', p.phone);
    expect(long).toHaveLength(200);
    expect(long.at(-1)?.body).toBe('bulk 204');

    expect((await s.api('/thread?channel=fax&party=x')).status).toBe(400);
    expect((await s.api('/thread?channel=sms')).status).toBe(400);
  });

  it('an email from a patient carries its subject and threading', async () => {
    const s = await boot();
    const p = patient();
    const first = await s.api<{ id: string; message_id: string }>('/email', { method: 'POST', body: { from: p.email, subject: 'Question about my bill', text: 'What is the charge for 11/3?' } });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ id: expect.stringMatching(/^eml_/), message_id: expect.stringMatching(/^<.+@example\.com>$/) });

    await s.practiceSendsEmail(p.email, 'Re: Question about my bill', 'It is the exam and cleaning.', first.body.message_id);
    const reply = await s.api<{ id: string; message_id: string }>('/email', {
      method: 'POST',
      body: { from: p.email, subject: 'Re: Question about my bill', text: 'Thank you.', in_reply_to: first.body.message_id },
    });

    await waitFor(() => expect(s.receiver.events.filter((e) => e.type === 'email.inbound')).toHaveLength(2));
    const inbound = s.receiver.events.filter((e) => e.type === 'email.inbound');
    expect(inbound[0]).toMatchObject({ subject: 'Question about my bill', in_reply_to: null, message_id: first.body.message_id, from: p.email, to: PRACTICE_EMAIL });
    expect(inbound[1]).toMatchObject({ subject: 'Re: Question about my bill', in_reply_to: first.body.message_id, message_id: reply.body.message_id });

    // The party matches the address whatever its case.
    const messages = await s.thread('email', p.email.toUpperCase());
    expect(messages.map((m) => [m.direction, m.subject, m.in_reply_to])).toEqual([
      ['inbound', 'Question about my bill', null],
      ['outbound', 'Re: Question about my bill', first.body.message_id],
      ['inbound', 'Re: Question about my bill', first.body.message_id],
    ]);
    expect(messages[0]?.message_id).toBe(first.body.message_id);
    expect(messages[0]?.body).toBe('What is the charge for 11/3?');
    // The email thread holds no text messages.
    expect(await s.thread('sms', p.email)).toEqual([]);
  });

  it('a whitespace-only body or text is refused before anything is queued', async () => {
    const s = await boot();
    const p = patient();
    const sms = (body: string) => s.api<{ error?: string; fields?: string[] }>('/sms', { method: 'POST', body: { from: p.phone, body } });
    const email = (text: string) => s.api<{ error?: string; fields?: string[] }>('/email', { method: 'POST', body: { from: p.email, subject: 'Hi', text } });
    for (const blank of ['   ', '\n', ' \t \n ']) {
      const a = await sms(blank);
      expect([a.status, a.body], 'sms').toEqual([400, { error: 'invalid_request', fields: ['body'] }]);
      const b = await email(blank);
      expect([b.status, b.body], 'email').toEqual([400, { error: 'invalid_request', fields: ['text'] }]);
    }
    expect(listMockMessages(s.m.ctx, { channel: 'sms' })).toEqual([]);
    expect(listMockMessages(s.m.ctx, { channel: 'email' })).toEqual([]);
    expect(listOutbox(s.m.ctx)).toEqual([]);
    // A message with real text around its spaces goes through untouched.
    const ok = await sms('  hello  ');
    expect(ok.status).toBe(200);
    expect((await s.thread('sms', p.phone))[0]?.body).toBe('  hello  ');
  });

  it('the practice answer carries the time zone the book uses', async () => {
    const s = await boot({ MOCKS_TIME_ZONE: 'America/New_York' });
    const res = await s.api<{ time_zone: string }>('/practice');
    expect(res.body.time_zone).toBe('America/New_York');
  });

  it('the mocks process serves no root favicon route (the page carries its own icon)', async () => {
    const s = await boot();
    expect((await fetch(`${s.m.url}/favicon.ico`)).status).toBe(404);
  });

  it('patient search finds fictional patients by name, phone or email', async () => {
    const s = await boot();
    const p = must(ds.patients.find((x) => x.phone !== null && x.email !== null && x.last_name.length > 4));
    const phone = must(p.phone);
    const email = must(p.email);
    const search = async (q: string) => {
      const res = await s.api<{ patients: { id: string; name: string; phone: string | null; email: string | null }[] }>(`/patients?q=${encodeURIComponent(q)}`);
      expect(res.status, `search ${q.length} characters`).toBe(200);
      return res.body.patients;
    };
    const digits = (v: string) => v.replace(/\D/g, '');
    const matches = (r: { name: string; phone: string | null; email: string | null }, q: string): boolean =>
      fold(r.name).includes(fold(q)) ||
      (r.phone ?? '').includes(q) ||
      digits(r.phone ?? '').includes(digits(q)) ||
      fold(r.email ?? '').includes(fold(q));

    for (const q of [p.last_name.toUpperCase(), p.last_name.slice(1, 5), `${p.first_name} ${p.last_name}`, phone, phone.slice(-7), `(${phone.slice(2, 5)}) ${phone.slice(5, 8)}-${phone.slice(8)}`, email, email.toUpperCase()]) {
      const found = await search(q);
      expect(found.length, q).toBeGreaterThan(0);
      expect(found.length, q).toBeLessThanOrEqual(20);
      expect(found.map((r) => r.id), q).toContain(p.id);
      expect(found.every((r) => matches(r, q)), q).toBe(true);
    }
    const one = (await search(email)).find((r) => r.id === p.id);
    expect(one).toEqual({ id: p.id, name: `${p.first_name} ${p.last_name}`, phone, email });

    expect(await search('zzzzqqqq')).toEqual([]);
    // No query lists the first twenty; a very common letter is capped too.
    expect((await search('')).length).toBe(20);
    expect((await search('a')).length).toBe(20);
  });

  it("Sign photo consent adds the patient's consent document, dated today, under the token (FD-75)", async () => {
    const s = await boot();
    const consents = (id: string) => s.m.store.list<{ id: string; patient_id: string; kind: string; title: string; created_on: string }>('document').filter((d) => d.patient_id === id && d.title === 'Photo and marketing consent');
    const signed = new Set(s.m.store.list<{ patient_id: string; title: string }>('document').filter((d) => d.title === 'Photo and marketing consent').map((d) => d.patient_id));
    const p = must(ds.patients.find((x) => x.status === 'active' && !signed.has(x.id)));
    expect(consents(p.id)).toEqual([]);
    const res = await s.api(`/patients/${p.id}/photo-consent`, { method: 'POST' });
    expect(res.status).toBe(204);
    const [doc] = consents(p.id);
    expect(doc).toMatchObject({ patient_id: p.id, kind: 'consent', title: 'Photo and marketing consent', created_on: TODAY });
    // Signing again adds another, with an id of its own; an unknown patient is 404 and adds nothing.
    expect((await s.api(`/patients/${p.id}/photo-consent`, { method: 'POST' })).status).toBe(204);
    expect(new Set(consents(p.id).map((d) => d.id)).size).toBe(2);
    expect(await s.api('/patients/pat_9999/photo-consent', { method: 'POST' })).toEqual({ status: 404, body: { error: 'not_found' } });
    // The page has the button.
    expect(await (await fetch(`${s.m.url}/sim`)).text()).toContain('Sign photo consent');
  });

  it('signing a note through the page API answers 204 and then 404', async () => {
    const s = await boot();
    const note = must(ds.incomplete_notes[0]);
    const book = async () => {
      const res = await s.api<BookDay>(`/book?date=${TODAY}`);
      expect(res.status).toBe(200);
      return res.body;
    };
    expect((await book()).incomplete_notes.map((n) => n.id)).toContain(note.id);
    const signed = await s.api(`/notes/${note.id}/sign`, { method: 'POST' });
    expect(signed.status).toBe(204);
    expect((await book()).incomplete_notes.map((n) => n.id)).not.toContain(note.id);
    expect((await s.api(`/notes/${note.id}/sign`, { method: 'POST' })).status).toBe(404);
    expect((await s.api('/book?date=2026-13-45')).status).toBe(400);
    expect((await s.api<BookDay>('/book')).body.date).toBe(TODAY); // today, in practice time
  });

  it('the pages send the content security policy and reference no other origin', async () => {
    const s = await boot();
    const policy = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:";
    for (const page of ['/sim', '/sim/book']) {
      const res = await fetch(`${s.m.url}${page}`);
      expect(res.headers.get('content-security-policy'), page).toBe(policy);
      const html = await res.text();
      expect(html, page).toMatch(/^<!doctype html>/i);
      // No absolute or protocol-relative URL, no external stylesheet, script, import or font.
      expect(html, page).not.toMatch(/https?:/i);
      expect(html, page).not.toMatch(/(?:src|href|action|srcset|poster)\s*=\s*["']?\s*\/\//i);
      // The only link is the empty icon that stops the browser asking for /favicon.ico.
      expect(html.match(/<link\b[^>]*>/gi), page).toEqual(['<link rel="icon" href="data:,">']);
      expect(html, page).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
      expect(html, page).not.toMatch(/@import|url\(\s*["']?(?!data:)/i);
      // The page uses the app's tokens, in both schemes, and works at phone width.
      expect(html, page).toContain('prefers-color-scheme: dark');
      expect(html, page).toContain('name="viewport"');
      expect(html, page).toContain('--accent: #1769c4');
      expect(html, page).toContain('--accent: #2a74d9');
      // An author display rule must not beat the hidden attribute (the simulator's party box).
      expect(html, page).toContain('[hidden] { display: none !important; }');
    }
  });
});
