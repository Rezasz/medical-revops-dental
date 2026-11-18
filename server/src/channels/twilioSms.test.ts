import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { captureLogger } from '../../test/helpers.js';
import type { FetchLike } from '../connectors/safeFetch.js';
import { UnsafeRequestError } from '../connectors/safeFetch.js';
import { TWILIO_SMS_STATUS_ROUTE } from './twilioWebhook.js';
import { createTwilioSmsProvider, testTwilioAccount, TWILIO_SMS_STATUS_PATH, type TwilioSmsOptions } from './twilioSms.js';
import { ChannelError } from './types.js';

// Provisional fixtures (test/fixtures/twilio/README.md): typed from the docs until real ones are captured.
const fixture = (name: string): string => readFileSync(new URL(`../../test/fixtures/twilio/${name}`, import.meta.url), 'utf8');

// An invented account and token; the practice's and a fictional patient's 555 numbers.
const ACCOUNT = 'AC0123456789abcdef0123456789abcdef';
const TOKEN = 'f00dfeedf00dfeedf00dfeedf00dfeed';
const SERVICE = 'MG0123456789abcdef0123456789abcdef';
const PRACTICE = '+16025550100';
const PATIENT = '+16025550142';
const TEXT = 'Your cleaning is Tuesday at 9.';

interface Call {
  url: string;
  init: RequestInit;
}

/** A fetch that records each call and answers `status` with `body`, or throws `error`. */
function fakeFetch(answer: { status?: number; body?: string; error?: unknown }): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    if (answer.error !== undefined) throw answer.error;
    return new Response(answer.body ?? '', { status: answer.status ?? 201, headers: { 'content-type': 'application/json' } });
  }) as FetchLike;
  return { fetch, calls };
}

function provider(fetch: FetchLike, o: Partial<TwilioSmsOptions> = {}) {
  const cap = captureLogger();
  const p = createTwilioSmsProvider({
    integrationId: 9,
    accountSid: ACCOUNT,
    authToken: TOKEN,
    from: PRACTICE,
    messagingServiceSid: null,
    publicUrl: 'https://medrev.example.test/',
    fetch,
    log: cap.log,
    ...o,
  });
  return { p, cap };
}

/** Nothing secret, no number and no text in the log. */
function expectClean(text: string): void {
  for (const secret of [TOKEN, Buffer.from(`${ACCOUNT}:${TOKEN}`).toString('base64'), PATIENT, PATIENT.slice(2), PRACTICE, TEXT]) {
    expect(text).not.toContain(secret);
  }
}

describe('the Twilio SMS provider', () => {
  it('posts To, From, Body and StatusCallback to the Messages API with Basic auth, and returns the SID', async () => {
    const { fetch, calls } = fakeFetch({ status: 201, body: fixture('message-created.json') });
    const { p, cap } = provider(fetch);
    expect([p.channel, p.from, p.integrationId]).toEqual(['sms', PRACTICE, 9]);

    const sent = await p.send(PATIENT, { body: TEXT });
    expect(sent).toEqual({ provider_message_id: 'SM0123456789abcdef0123456789ab0001' });
    expect(calls).toHaveLength(1);
    const [call] = calls as [Call];
    expect(call.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}/Messages.json`);
    expect(call.init.method).toBe('POST');
    const headers = new Headers(call.init.headers);
    expect(headers.get('authorization')).toBe(`Basic ${Buffer.from(`${ACCOUNT}:${TOKEN}`).toString('base64')}`);
    expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(String(call.init.body)))).toEqual({
      To: PATIENT,
      From: PRACTICE,
      Body: TEXT,
      StatusCallback: 'https://medrev.example.test/webhooks/twilio/sms/status',
    });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expectClean(cap.text());
  });

  it('sends MessagingServiceSid instead of From when the connector names a service', async () => {
    const { fetch, calls } = fakeFetch({ status: 201, body: fixture('message-created.json') });
    await provider(fetch, { messagingServiceSid: SERVICE }).p.send(PATIENT, { body: TEXT });
    const form = Object.fromEntries(new URLSearchParams(String(calls[0]?.init.body)));
    expect(form.MessagingServiceSid).toBe(SERVICE);
    expect(form.From).toBeUndefined();
  });

  it('the status callback it sends is the route the webhook registers', () => {
    expect(TWILIO_SMS_STATUS_PATH).toBe(TWILIO_SMS_STATUS_ROUTE);
  });

  it("maps Twilio's errors to the channel error codes, with nothing secret in the error or the log", async () => {
    const cases: [{ status?: number; body?: string; error?: unknown }, string][] = [
      [{ status: 401, body: fixture('error-401.json') }, 'unauthorized'],
      [{ status: 403, body: '{}' }, 'unauthorized'],
      [{ status: 400, body: fixture('error-400-invalid-to.json') }, 'invalid_request'],
      [{ status: 404, body: '{}' }, 'invalid_request'],
      [{ status: 429, body: '{}' }, 'unavailable'],
      [{ status: 500, body: 'oops' }, 'unavailable'],
      [{ status: 201, body: 'not json' }, 'unavailable'],
      [{ status: 201, body: '{"sid":"nope"}' }, 'unavailable'],
      [{ error: new TypeError('fetch failed') }, 'unavailable'],
      [{ error: new UnsafeRequestError('address') }, 'blocked'],
      [{ error: new UnsafeRequestError('timeout') }, 'timeout'],
    ];
    for (const [answer, code] of cases) {
      const { p, cap } = provider(fakeFetch(answer).fetch);
      const err = await p.send(PATIENT, { body: TEXT }).catch((e: unknown) => e);
      expect(err, code).toBeInstanceOf(ChannelError);
      expect((err as ChannelError).code, JSON.stringify(answer.status)).toBe(code);
      expectClean(`${(err as Error).message} ${cap.text()}`);
    }
    // Twilio's numeric code is logged: it says why (21211 here), and holds nothing of the patient.
    const { p, cap } = provider(fakeFetch({ status: 400, body: fixture('error-400-invalid-to.json') }).fetch);
    await p.send(PATIENT, { body: TEXT }).catch(() => {});
    expect(cap.lines().find((l) => l.msg === 'channel send failed')).toMatchObject({ integration_id: 9, status: 400, twilio_code: 21211, err_class: 'invalid_request' });
  });

  it('makes no request without a token, and is unauthorized', async () => {
    const { fetch, calls } = fakeFetch({ status: 201, body: fixture('message-created.json') });
    const err = await provider(fetch, { authToken: null }).p.send(PATIENT, { body: TEXT }).catch((e: unknown) => e);
    expect((err as ChannelError).code).toBe('unauthorized');
    expect(calls).toHaveLength(0);
  });

  it("honours the caller's signal: an aborted send is a timeout", async () => {
    const fetch = (async (_input: string | URL, init: RequestInit = {}) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)))) as FetchLike;
    const controller = new AbortController();
    const pending = provider(fetch).p.send(PATIENT, { body: TEXT }, undefined, controller.signal).catch((e: unknown) => e);
    controller.abort();
    // At once, not at the provider's own 10-s limit.
    const settled = await Promise.race([pending, new Promise((r) => setTimeout(() => r('still waiting'), 1_000))]);
    expect((settled as ChannelError).code).toBe('timeout');
  });
});

describe("the Twilio connector's test", () => {
  it('reads the account with a GET and Basic auth, never a send, and names its type', async () => {
    const { fetch, calls } = fakeFetch({ status: 200, body: fixture('account-fetched.json') });
    expect(await testTwilioAccount(fetch, ACCOUNT, TOKEN, new AbortController().signal)).toEqual({ ok: true, summary: 'Twilio account accepted (Trial)' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT}.json`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('a wrong token is unauthorized; a bad SID or no token makes no request', async () => {
    const signal = new AbortController().signal;
    expect(await testTwilioAccount(fakeFetch({ status: 401, body: fixture('error-401.json') }).fetch, ACCOUNT, TOKEN, signal)).toEqual({ ok: false, errorClass: 'unauthorized' });
    expect(await testTwilioAccount(fakeFetch({ status: 500 }).fetch, ACCOUNT, TOKEN, signal)).toEqual({ ok: false, errorClass: 'unavailable' });
    const { fetch, calls } = fakeFetch({ status: 200, body: fixture('account-fetched.json') });
    expect(await testTwilioAccount(fetch, 'AC../../evil', TOKEN, signal)).toEqual({ ok: false, errorClass: 'invalid_request' });
    expect(await testTwilioAccount(fetch, ACCOUNT, null, signal)).toEqual({ ok: false, errorClass: 'unauthorized' });
    expect(calls).toHaveLength(0);
  });
});
