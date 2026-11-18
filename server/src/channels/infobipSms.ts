// The Infobip SMS provider (FD-155): the fallback to Twilio's (FD-154), through Infobip's SMS API v2
// (`POST /sms/2/text/advanced`) with the account's API key (`Authorization: App <key>`). The base URL is Infobip's API
// host, the account's own `https://<id>.api.infobip.com` or the shared `https://api.infobip.com`, checked here on every request as the store checks it when written; the
// rest of each URL is fixed. Infobip writes numbers as digits with no "+", both ways. Every request goes through
// FD-12's safe fetch (no redirects, a size cap, a time limit). Logs carry the integration id, the HTTP status, the
// message id and Infobip's error name: never the key, a number or the text.

import type { ChannelErrorCode } from '../contracts.js';
import { UnsafeRequestError, type FetchLike } from '../connectors/safeFetch.js';
import type { Logger } from '../deps.js';
import type { IntegrationTestResult } from '../integrations/store.js';
import { phoneDigits } from '../lib/phone.js';
import { CHANNEL_SEND_TIMEOUT_MS } from './mockSms.js';
import { ChannelError, type ChannelProvider } from './types.js';

/** Infobip's API host, the account's own or the shared one, over https, and nothing else: no path, port, user or query. */
export const INFOBIP_BASE_URL = /^https:\/\/(?:[a-z0-9]+\.)?api\.infobip\.com\/?$/;
/** The delivery report's path, under PUBLIC_URL; the webhook registers it (infobipWebhook.ts). */
export const INFOBIP_SMS_STATUS_PATH = '/webhooks/infobip/sms/status';
/** Infobip's message ids: a number, a UUID-like token, or one an API client chose; never a space or a slash. */
export const INFOBIP_MESSAGE_ID = /^[A-Za-z0-9_-]{1,100}$/;
/** Infobip's error names (requestError.serviceException.messageId), which name a class and hold no value. */
const ERROR_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export interface InfobipSmsOptions {
  integrationId: number;
  /** `https://<id>.api.infobip.com` or `https://api.infobip.com`; anything else makes no request */
  baseUrl: string;
  /** null when the integration has none set: every send is then unauthorized, and no request is made */
  apiKey: string | null;
  /** the practice's number, E.164 */
  from: string;
  /** PUBLIC_URL, where Infobip posts each message's delivery report */
  publicUrl: string;
  /** FD-12's safe fetch (the registry's) */
  fetch: FetchLike;
  log: Logger;
}

/** The checked host's origin, or null: a trailing slash is dropped. */
export function infobipOrigin(baseUrl: unknown): string | null {
  return typeof baseUrl === 'string' && INFOBIP_BASE_URL.test(baseUrl) ? baseUrl.replace(/\/$/, '') : null;
}

/** Infobip's error name from an error body, or null: the name is safe to log, the text is not. */
async function errorName(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { requestError?: { serviceException?: { messageId?: unknown } } };
    const name = body.requestError?.serviceException?.messageId;
    return typeof name === 'string' && ERROR_NAME.test(name) ? name : null;
  } catch {
    return null;
  }
}

function codeOf(err: unknown, deadline: AbortSignal): ChannelErrorCode {
  if (err instanceof UnsafeRequestError) return err.reason === 'timeout' ? 'timeout' : 'blocked';
  if (deadline.aborted) return 'timeout';
  return 'unavailable';
}

/** As Twilio's: 401 and 403 are the key; 400 and 404 a request Infobip refuses; the rest unavailable. */
function statusCode(status: number): ChannelErrorCode {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 400 || status === 404) return 'invalid_request';
  return 'unavailable';
}

interface SentMessage {
  messageId?: unknown;
  status?: { groupName?: unknown; name?: unknown };
}

export function createInfobipSmsProvider(o: InfobipSmsOptions): ChannelProvider {
  const fail = (code: ChannelErrorCode, status: number | null, infobip: string | null = null): ChannelError => {
    o.log.warn({ integration_id: o.integrationId, channel: 'sms', status, infobip_error: infobip, err_class: code }, 'channel send failed');
    return new ChannelError(code);
  };
  return {
    channel: 'sms',
    integrationId: o.integrationId,
    from: o.from,
    async send(to, content, _opts, signal) {
      const origin = infobipOrigin(o.baseUrl);
      if (!origin) throw fail('blocked', null);
      if (!o.apiKey) throw fail('unauthorized', null);
      const body = {
        messages: [
          {
            destinations: [{ to: phoneDigits(to) }],
            from: phoneDigits(o.from),
            text: content.body,
            notifyUrl: `${o.publicUrl.replace(/\/+$/, '')}${INFOBIP_SMS_STATUS_PATH}`,
            notifyContentType: 'application/json',
          },
        ],
      };

      const timeout = AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS);
      const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await o.fetch(`${origin}/sms/2/text/advanced`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `App ${o.apiKey}` },
          body: JSON.stringify(body),
          signal: deadline,
        });
      } catch (err) {
        throw fail(codeOf(err, deadline), null);
      }
      if (res.status < 200 || res.status > 299) throw fail(statusCode(res.status), res.status, await errorName(res));
      let message: SentMessage | undefined;
      try {
        message = ((await res.json()) as { messages?: SentMessage[] }).messages?.[0];
      } catch (err) {
        throw fail(err instanceof UnsafeRequestError || deadline.aborted ? codeOf(err, deadline) : 'unavailable', res.status);
      }
      // A 200 can still carry a refusal: a trial account texting a number it has not verified
      // (REJECTED_DESTINATION_NOT_REGISTERED), no credit, a destination Infobip will not reach. That text is not sent: the
      // gate marks it failed, "Not delivered" in the thread, and the log names the status.
      if (message?.status?.groupName === 'REJECTED') {
        const name = message.status.name;
        throw fail('invalid_request', res.status, typeof name === 'string' && ERROR_NAME.test(name) ? name : 'REJECTED');
      }
      const id = message?.messageId;
      if (typeof id !== 'string' || !INFOBIP_MESSAGE_ID.test(id)) throw fail('unavailable', res.status);
      o.log.info({ integration_id: o.integrationId, channel: 'sms', provider_message_id: id }, 'channel send accepted');
      return { provider_message_id: id };
    },
  };
}

/**
 * The connector's test: `GET /sms/3/logs?limit=1`, read-only, never a send, and within an SMS key's scopes (the account
 * balance is not: such a key gets 403 there). Ok on 2xx; 401 unauthorized; 403 unauthorized, a key without SMS
 * permission; a base URL off Infobip's API hosts makes no request.
 */
export async function testInfobipAccount(fetch: FetchLike, baseUrl: unknown, apiKey: string | null, signal: AbortSignal): Promise<IntegrationTestResult> {
  const origin = infobipOrigin(baseUrl);
  if (!origin) return { ok: false, errorClass: 'invalid_request' };
  if (!apiKey) return { ok: false, errorClass: 'unauthorized' };
  try {
    const res = await fetch(`${origin}/sms/3/logs?limit=1`, { method: 'GET', headers: { accept: 'application/json', authorization: `App ${apiKey}` }, signal });
    await res.body?.cancel().catch(() => {});
    if (res.status >= 200 && res.status <= 299) return { ok: true, summary: 'Infobip API key accepted' };
    // Infobip answers 403 to a key it knows that lacks the scope.
    if (res.status === 403) return { ok: false, errorClass: 'unauthorized', summary: 'Key lacks SMS permission' };
    return { ok: false, errorClass: statusCode(res.status) === 'unauthorized' ? 'unauthorized' : 'unavailable' };
  } catch (err) {
    if (err instanceof UnsafeRequestError) return { ok: false, errorClass: err.reason === 'timeout' ? 'timeout' : 'blocked' };
    return { ok: false, errorClass: signal.aborted ? 'timeout' : 'unavailable' };
  }
}
