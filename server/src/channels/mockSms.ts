// The mock SMS provider's adapter (FD-13's API, spec §6.3), and the request step both mock adapters share. Every
// request goes through FD-12's safe fetch, so a base URL an admin typed cannot reach the server's own network. Logs
// carry the integration id, the provider's message id, the status code and the error class: never the key, the
// address or the message.

import type { z } from 'zod';
import type { ChannelErrorCode } from '../contracts.js';
import { UnsafeRequestError, type FetchLike } from '../connectors/safeFetch.js';
import type { Logger } from '../deps.js';
import { SmsSendRequest, SmsSendResponse } from '../integrations/contracts/mockProvider.js';
import { ChannelError, type ChannelProvider } from './types.js';

/** A send that takes longer is a timeout. */
export const CHANNEL_SEND_TIMEOUT_MS = 10_000;

export interface MockProviderOptions {
  integrationId: number;
  baseUrl: string;
  /** the practice's number or address on the channel */
  from: string;
  /** null when the integration has none set: every send is then unauthorized, and no request is made */
  apiKey: string | null;
  /** FD-12's safe fetch (the registry's, with the egress allowlist) */
  fetch: FetchLike;
  log: Logger;
}

function codeOf(err: unknown, deadline: AbortSignal): ChannelErrorCode {
  if (err instanceof UnsafeRequestError) return err.reason === 'timeout' ? 'timeout' : 'blocked';
  if (deadline.aborted) return 'timeout';
  return 'unavailable';
}

/**
 * Validates the request by the provider's contract, POSTs it with the API key, and parses the answer by `response`.
 * 401 is unauthorized, 400 (or a request the contract refuses) invalid_request, any other non-2xx, a network error or
 * an answer that does not parse unavailable, running out of time timeout, and a safe-fetch refusal blocked.
 */
export async function postToMockProvider<T>(
  o: MockProviderOptions,
  channel: 'sms' | 'email' | 'voice',
  request: { path: string; body: unknown; schema: z.ZodType },
  response: z.ZodType<T>,
  signal?: AbortSignal,
): Promise<T> {
  const fail = (code: ChannelErrorCode, status: number | null): ChannelError => {
    o.log.warn({ integration_id: o.integrationId, channel, status, err_class: code }, 'channel send failed');
    return new ChannelError(code);
  };
  if (!request.schema.safeParse(request.body).success) throw fail('invalid_request', null);
  if (!o.apiKey) throw fail('unauthorized', null);

  const timeout = AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const url = `${o.baseUrl.replace(/\/+$/, '')}${request.path}`;
  let res: Response;
  try {
    res = await o.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${o.apiKey}` },
      body: JSON.stringify(request.body),
      signal: deadline,
    });
  } catch (err) {
    throw fail(codeOf(err, deadline), null);
  }

  if (res.status < 200 || res.status > 299) {
    await res.body?.cancel().catch(() => {});
    throw fail(res.status === 401 ? 'unauthorized' : res.status === 400 ? 'invalid_request' : 'unavailable', res.status);
  }
  let payload: unknown;
  try {
    payload = await res.json();
  } catch (err) {
    // A body cut off by the size cap or the deadline says so; anything else is an answer that does not parse.
    throw fail(err instanceof UnsafeRequestError || deadline.aborted ? codeOf(err, deadline) : 'unavailable', res.status);
  }
  const parsed = response.safeParse(payload);
  if (!parsed.success) throw fail('unavailable', res.status);
  return parsed.data;
}

export function createMockSmsProvider(o: MockProviderOptions): ChannelProvider {
  return {
    channel: 'sms',
    integrationId: o.integrationId,
    from: o.from,
    async send(to, content, opts, signal) {
      const body: SmsSendRequest = { from: o.from, to, body: content.body, ...(opts?.client_ref !== undefined ? { client_ref: opts.client_ref } : {}) };
      const answer = await postToMockProvider(o, 'sms', { path: '/sms/v1/messages', body, schema: SmsSendRequest }, SmsSendResponse, signal);
      o.log.info({ integration_id: o.integrationId, channel: 'sms', provider_message_id: answer.id }, 'channel send accepted');
      return { provider_message_id: answer.id };
    },
  };
}
