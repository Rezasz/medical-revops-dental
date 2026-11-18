import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { captureLogger } from '../../test/helpers.js';
import type { FetchLike } from '../connectors/safeFetch.js';
import { UnsafeRequestError } from '../connectors/safeFetch.js';
import { PROVIDERS } from '../integrations/providers.js';
import { INFOBIP_SMS_STATUS_ROUTE } from './infobipWebhook.js';
import { createInfobipSmsProvider, INFOBIP_SMS_STATUS_PATH, testInfobipAccount, type InfobipSmsOptions } from './infobipSms.js';
import { ChannelError } from './types.js';

// Provisional fixtures (test/fixtures/infobip/README.md): typed from the docs until real ones are captured.
const fixture = (name: string): string => readFileSync(new URL(`../../test/fixtures/infobip/${name}`, import.meta.url), 'utf8');

// An invented account host and key; the practice's and a fictional patient's 555 numbers.
const BASE = 'https://abc123.api.infobip.com';
const KEY = 'f00dfeedf00dfeedf00dfeedf00dfeed-0000';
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
    return new Response(answer.body ?? '', { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as FetchLike;
  return { fetch, calls };
}

function provider(fetch: FetchLike, o: Partial<InfobipSmsOptions> = {}) {
  const cap = captureLogger();
  const p = createInfobipSmsProvider({ integrationId: 11, baseUrl: BASE, apiKey: KEY, from: PRACTICE, publicUrl: 'https://medrev.example.test/', fetch, log: cap.log, ...o });
  return { p, cap };
}

/** Nothing secret, no number and no text in the log. */
function expectClean(text: string): void {
  for (const secret of [KEY, PATIENT, PATIENT.slice(1), PATIENT.slice(2), PRACTICE.slice(1), TEXT]) {
    expect(text).not.toContain(secret);
  }
}

describe('the Infobip SMS provider', () => {
  it("posts the text to the account's /sms/2/text/advanced with the App key and the report URL, and returns the message id", async () => {
    const { fetch, calls } = fakeFetch({ status: 200, body: fixture('message-sent.json') });
    const { p, cap } = provider(fetch);
    expect([p.channel, p.from, p.integrationId]).toEqual(['sms', PRACTICE, 11]);

    expect(await p.send(PATIENT, { body: TEXT })).toEqual({ provider_message_id: '2034072219640523073' });
    expect(calls).toHaveLength(1);
    const [call] = calls as [Call];
    expect(call.url).toBe('https://abc123.api.infobip.com/sms/2/text/advanced');
    expect(call.init.method).toBe('POST');
    const headers = new Headers(call.init.headers);
    expect(headers.get('authorization')).toBe(`App ${KEY}`);
    expect(headers.get('content-type')).toBe('application/json');
    // Infobip writes numbers as digits, no "+".
    expect(JSON.parse(String(call.init.body))).toEqual({
      messages: [
        {
          destinations: [{ to: '16025550142' }],
          from: '16025550100',
          text: TEXT,
          notifyUrl: 'https://medrev.example.test/webhooks/infobip/sms/status',
          notifyContentType: 'application/json',
        },
      ],
    });
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expectClean(cap.text());
  });

  it('the report URL it sends is the route the webhook registers', () => {
    expect(INFOBIP_SMS_STATUS_PATH).toBe(INFOBIP_SMS_STATUS_ROUTE);
  });

  it("maps Infobip's errors to the channel error codes, with nothing secret in the error or the log", async () => {
    const cases: [{ status?: number; body?: string; error?: unknown }, string][] = [
      [{ status: 401, body: fixture('error-401.json') }, 'unauthorized'],
      [{ status: 403, body: '{}' }, 'unauthorized'],
      [{ status: 400, body: fixture('error-400.json') }, 'invalid_request'],
      [{ status: 404, body: '{}' }, 'invalid_request'],
      [{ status: 200, body: fixture('message-rejected.json') }, 'invalid_request'],
      [{ status: 429, body: '{}' }, 'unavailable'],
      [{ status: 500, body: 'oops' }, 'unavailable'],
      [{ status: 200, body: 'not json' }, 'unavailable'],
      [{ status: 200, body: '{"messages":[{"messageId":"a b/c"}]}' }, 'unavailable'],
      [{ status: 200, body: '{}' }, 'unavailable'],
      [{ error: new TypeError('fetch failed') }, 'unavailable'],
      [{ error: new UnsafeRequestError('address') }, 'blocked'],
      [{ error: new UnsafeRequestError('timeout') }, 'timeout'],
    ];
    for (const [answer, code] of cases) {
      const { p, cap } = provider(fakeFetch(answer).fetch);
      const err = await p.send(PATIENT, { body: TEXT }).catch((e: unknown) => e);
      expect(err, code).toBeInstanceOf(ChannelError);
      expect((err as ChannelError).code, `${answer.status} ${answer.body ?? ''}`).toBe(code);
      expectClean(`${(err as Error).message} ${cap.text()}`);
    }
    // Infobip's error name is logged: it says why, and holds nothing of the patient.
    const { p, cap } = provider(fakeFetch({ status: 401, body: fixture('error-401.json') }).fetch);
    await p.send(PATIENT, { body: TEXT }).catch(() => {});
    expect(cap.lines().find((l) => l.msg === 'channel send failed')).toMatchObject({ integration_id: 11, status: 401, infobip_error: 'UNAUTHORIZED', err_class: 'unauthorized' });
    // A trial account's text to a number it has not verified: the status's name says so.
    const trial = provider(fakeFetch({ status: 200, body: fixture('message-rejected.json') }).fetch);
    await trial.p.send(PATIENT, { body: TEXT }).catch(() => {});
    expect(trial.cap.lines().find((l) => l.msg === 'channel send failed')).toMatchObject({ status: 200, infobip_error: 'REJECTED_DESTINATION_NOT_REGISTERED', err_class: 'invalid_request' });
  });

  it('makes no request without a key, or to a base URL off Infobip, http or with a path', async () => {
    const { fetch, calls } = fakeFetch({ status: 200, body: fixture('message-sent.json') });
    expect(((await provider(fetch, { apiKey: null }).p.send(PATIENT, { body: TEXT }).catch((e: unknown) => e)) as ChannelError).code).toBe('unauthorized');
    for (const baseUrl of ['http://abc123.api.infobip.com', 'https://evil.example.com', 'https://abc123.api.infobip.com.evil.example', 'https://abc123.api.infobip.com/x', 'https://a.b.api.infobip.com', 'https://u:p@abc123.api.infobip.com']) {
      const err = await provider(fetch, { baseUrl }).p.send(PATIENT, { body: TEXT }).catch((e: unknown) => e);
      expect((err as ChannelError).code, baseUrl).toBe('blocked');
    }
    expect(calls).toHaveLength(0);
    // The shared host is Infobip's too.
    const shared = fakeFetch({ status: 200, body: fixture('message-sent.json') });
    await provider(shared.fetch, { baseUrl: 'https://api.infobip.com/' }).p.send(PATIENT, { body: TEXT }).catch(() => {});
    expect(shared.calls.map((c) => c.url)).toEqual(['https://api.infobip.com/sms/2/text/advanced']);
  });

  it('the store takes only an https Infobip API host as the base URL', () => {
    const config = PROVIDERS.infobip_sms!.config;
    for (const base_url of ['https://abc123.api.infobip.com', 'https://api.infobip.com', 'https://api.infobip.com/']) {
      expect(config.safeParse({ base_url, from_number: '+12036330100' }).success, base_url).toBe(true);
    }
    for (const base_url of ['http://abc123.api.infobip.com', 'http://api.infobip.com', 'https://xapi.infobip.com', 'https://api.infobip.com/sms', 'https://abc123.api.infobip.com.evil.example', 'https://127.0.0.1', 'abc123.api.infobip.com']) {
      expect(config.safeParse({ base_url, from_number: PRACTICE }).success, base_url).toBe(false);
    }
    expect(config.safeParse({ base_url: 'https://abc123.api.infobip.com', from_number: PRACTICE, api_key: KEY }).success).toBe(false);
  });

  it("honours the caller's signal: an aborted send is a timeout", async () => {
    const fetch = (async (_input: string | URL, init: RequestInit = {}) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)))) as FetchLike;
    const controller = new AbortController();
    const pending = provider(fetch).p.send(PATIENT, { body: TEXT }, undefined, controller.signal).catch((e: unknown) => e);
    controller.abort();
    const settled = await Promise.race([pending, new Promise((r) => setTimeout(() => r('still waiting'), 1_000))]);
    expect((settled as ChannelError).code).toBe('timeout');
  });
});

describe("the Infobip connector's test", () => {
  it('reads one SMS log line with a GET and the App key, never a send', async () => {
    const { fetch, calls } = fakeFetch({ status: 200, body: fixture('sms-logs.json') });
    expect(await testInfobipAccount(fetch, BASE, KEY, new AbortController().signal)).toEqual({ ok: true, summary: 'Infobip API key accepted' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://abc123.api.infobip.com/sms/3/logs?limit=1');
    expect(calls[0]?.init.method).toBe('GET');
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe(`App ${KEY}`);
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('a wrong key is unauthorized, a key without SMS permission says so; a bad base URL or no key makes no request', async () => {
    const signal = new AbortController().signal;
    expect(await testInfobipAccount(fakeFetch({ status: 401, body: fixture('error-401.json') }).fetch, BASE, KEY, signal)).toEqual({ ok: false, errorClass: 'unauthorized' });
    expect(await testInfobipAccount(fakeFetch({ status: 403, body: '{}' }).fetch, BASE, KEY, signal)).toEqual({ ok: false, errorClass: 'unauthorized', summary: 'Key lacks SMS permission' });
    expect(await testInfobipAccount(fakeFetch({ status: 500 }).fetch, BASE, KEY, signal)).toEqual({ ok: false, errorClass: 'unavailable' });
    const { fetch, calls } = fakeFetch({ status: 200, body: fixture('sms-logs.json') });
    expect(await testInfobipAccount(fetch, 'https://evil.example.com', KEY, signal)).toEqual({ ok: false, errorClass: 'invalid_request' });
    expect(await testInfobipAccount(fetch, BASE, null, signal)).toEqual({ ok: false, errorClass: 'unauthorized' });
    expect(calls).toHaveLength(0);
  });
});
