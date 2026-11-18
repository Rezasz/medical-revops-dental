// The Twilio SMS provider (FD-154): real texts for the live demo, through Twilio's Messages API with the account's SID
// and Auth Token (HTTP Basic). The host is fixed here, https://api.twilio.com, and the Account SID is a checked token,
// so no admin-typed value reaches the URL beyond it. Every request goes through FD-12's safe fetch (no redirects, a size
// cap, a time limit). Logs carry the integration id, the HTTP status, Twilio's numeric error code and the message SID:
// never the token, a number or the text.

import type { ChannelErrorCode } from '../contracts.js';
import { UnsafeRequestError, type FetchLike } from '../connectors/safeFetch.js';
import type { Logger } from '../deps.js';
import type { IntegrationTestResult } from '../integrations/store.js';
import { CHANNEL_SEND_TIMEOUT_MS } from './mockSms.js';
import { ChannelError, type ChannelProvider } from './types.js';

export const TWILIO_API_BASE = 'https://api.twilio.com/2010-04-01';
/** The status callback's path, under PUBLIC_URL; the webhook registers it (twilioWebhook.ts). */
export const TWILIO_SMS_STATUS_PATH = '/webhooks/twilio/sms/status';

export const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
export const MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;
export const MESSAGE_SID = /^(SM|MM)[0-9a-fA-F]{32}$/;

export interface TwilioSmsOptions {
  integrationId: number;
  accountSid: string;
  /** null when the integration has none set: every send is then unauthorized, and no request is made */
  authToken: string | null;
  /** the practice's number, E.164 */
  from: string;
  /** when set, Twilio picks the sender from the service and `from` is not sent */
  messagingServiceSid: string | null;
  /** PUBLIC_URL, where Twilio posts each message's status */
  publicUrl: string;
  /** FD-12's safe fetch (the registry's) */
  fetch: FetchLike;
  log: Logger;
}

const basicAuth = (accountSid: string, authToken: string): string => `Basic ${Buffer.from(`${accountSid}:${authToken}`, 'utf8').toString('base64')}`;

/** Twilio's numeric error code from an error body, or null: the code is safe to log, the message is not. */
async function twilioCode(res: Response): Promise<number | null> {
  try {
    const body = (await res.json()) as { code?: unknown };
    return Number.isSafeInteger(body.code) ? (body.code as number) : null;
  } catch {
    return null;
  }
}

function codeOf(err: unknown, deadline: AbortSignal): ChannelErrorCode {
  if (err instanceof UnsafeRequestError) return err.reason === 'timeout' ? 'timeout' : 'blocked';
  if (deadline.aborted) return 'timeout';
  return 'unavailable';
}

/** 401 and 403 are the credentials; 400 and 404 a request Twilio refuses (a bad number, a wrong SID); the rest unavailable. */
function statusCode(status: number): ChannelErrorCode {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 400 || status === 404) return 'invalid_request';
  return 'unavailable';
}

export function createTwilioSmsProvider(o: TwilioSmsOptions): ChannelProvider {
  const fail = (code: ChannelErrorCode, status: number | null, twilio: number | null = null): ChannelError => {
    o.log.warn({ integration_id: o.integrationId, channel: 'sms', status, twilio_code: twilio, err_class: code }, 'channel send failed');
    return new ChannelError(code);
  };
  return {
    channel: 'sms',
    integrationId: o.integrationId,
    from: o.from,
    async send(to, content, _opts, signal) {
      if (!ACCOUNT_SID.test(o.accountSid)) throw fail('invalid_request', null);
      if (!o.authToken) throw fail('unauthorized', null);
      const form = new URLSearchParams({ To: to, Body: content.body, StatusCallback: `${o.publicUrl.replace(/\/+$/, '')}${TWILIO_SMS_STATUS_PATH}` });
      if (o.messagingServiceSid) form.set('MessagingServiceSid', o.messagingServiceSid);
      else form.set('From', o.from);

      const timeout = AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS);
      const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await o.fetch(`${TWILIO_API_BASE}/Accounts/${o.accountSid}/Messages.json`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth(o.accountSid, o.authToken) },
          body: form.toString(),
          signal: deadline,
        });
      } catch (err) {
        throw fail(codeOf(err, deadline), null);
      }
      if (res.status < 200 || res.status > 299) throw fail(statusCode(res.status), res.status, await twilioCode(res));
      let sid: unknown;
      try {
        sid = ((await res.json()) as { sid?: unknown }).sid;
      } catch (err) {
        throw fail(err instanceof UnsafeRequestError || deadline.aborted ? codeOf(err, deadline) : 'unavailable', res.status);
      }
      if (typeof sid !== 'string' || !MESSAGE_SID.test(sid)) throw fail('unavailable', res.status);
      o.log.info({ integration_id: o.integrationId, channel: 'sms', provider_message_id: sid }, 'channel send accepted');
      return { provider_message_id: sid };
    },
  };
}

/**
 * The connector's test: `GET /Accounts/{Sid}.json`, read-only, never a send. Ok with the account's type (Trial or
 * Full); 401 or 403 unauthorized; anything else unavailable, blocked or timeout.
 */
export async function testTwilioAccount(fetch: FetchLike, accountSid: unknown, authToken: string | null, signal: AbortSignal): Promise<IntegrationTestResult> {
  if (typeof accountSid !== 'string' || !ACCOUNT_SID.test(accountSid)) return { ok: false, errorClass: 'invalid_request' };
  if (!authToken) return { ok: false, errorClass: 'unauthorized' };
  try {
    const res = await fetch(`${TWILIO_API_BASE}/Accounts/${accountSid}.json`, { method: 'GET', headers: { authorization: basicAuth(accountSid, authToken) }, signal });
    if (res.status < 200 || res.status > 299) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, errorClass: statusCode(res.status) === 'unauthorized' ? 'unauthorized' : 'unavailable' };
    }
    const type = ((await res.json().catch(() => ({}))) as { type?: unknown }).type;
    return { ok: true, summary: type === 'Trial' || type === 'Full' ? `Twilio account accepted (${type})` : 'Twilio account accepted' };
  } catch (err) {
    if (err instanceof UnsafeRequestError) return { ok: false, errorClass: err.reason === 'timeout' ? 'timeout' : 'blocked' };
    return { ok: false, errorClass: signal.aborted ? 'timeout' : 'unavailable' };
  }
}
