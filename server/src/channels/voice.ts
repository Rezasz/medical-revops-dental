// The mock voice provider's adapter (FD-63's API, FD-64, spec §6.10): a send says a turn into the live call it names,
// or with no call dials the number with its opening. Only the gate sends (scan.test.ts). Its call control, forward and
// hang-up, sends nothing to the patient; only calls/ asks for it. Every request goes through FD-12's safe fetch. Logs
// carry the integration id, the call id, the status code and the error class: never the key, the number or the words.

import type { ChannelErrorCode } from '../contracts.js';
import { UnsafeRequestError } from '../connectors/safeFetch.js';
import { VoiceDialRequest, VoiceDialResponse, VoiceSayRequest, VoiceSayResponse } from '../integrations/contracts/mockVoice.js';
import { CHANNEL_SEND_TIMEOUT_MS, postToMockProvider, type MockProviderOptions } from './mockSms.js';
import { ChannelError, type ChannelProvider, type VoiceControl } from './types.js';

const callPath = (callId: string, action: 'say' | 'forward' | 'hangup'): string => `/voice/v1/calls/${encodeURIComponent(callId)}/${action}`;

export function createMockVoiceProvider(o: MockProviderOptions): ChannelProvider {
  return {
    channel: 'voice',
    integrationId: o.integrationId,
    from: o.from,
    async send(to, content, opts, signal) {
      const ref = opts?.client_ref !== undefined ? { client_ref: opts.client_ref } : {};
      if (opts?.call_id !== undefined) {
        // A turn into the live call: the provider's turn id is the message's. A call that has ended is unavailable.
        const body: VoiceSayRequest = { text: content.body, ...ref };
        const said = await postToMockProvider(o, 'voice', { path: callPath(opts.call_id, 'say'), body, schema: VoiceSayRequest }, VoiceSayResponse, signal);
        return { provider_message_id: said.id };
      }
      // A dial: the call's id is the message's, so the call's first status finds it (findOutboundByProviderId).
      const body: VoiceDialRequest = { from: o.from, to, say: content.body, ...ref };
      const dialled = await postToMockProvider(o, 'voice', { path: '/voice/v1/calls', body, schema: VoiceDialRequest }, VoiceDialResponse, signal);
      return { provider_message_id: dialled.id };
    },
  };
}

/**
 * Forward and hang-up. Hanging up a call that has already ended (the caller hung up first: the provider's 409
 * `not_in_progress`) is done, not a failure; a 404 or anything else throws ChannelError.
 */
export function createMockVoiceControl(o: MockProviderOptions): VoiceControl {
  async function post(callId: string, action: 'forward' | 'hangup', signal?: AbortSignal): Promise<void> {
    const fail = (code: ChannelErrorCode, status: number | null): ChannelError => {
      o.log.warn({ integration_id: o.integrationId, channel: 'voice', call_id: callId, action, status, err_class: code }, 'voice control failed');
      return new ChannelError(code);
    };
    if (!o.apiKey) throw fail('unauthorized', null);
    const timeout = AbortSignal.timeout(CHANNEL_SEND_TIMEOUT_MS);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await o.fetch(`${o.baseUrl.replace(/\/+$/, '')}${callPath(callId, action)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${o.apiKey}` },
        body: '{}',
        signal: deadline,
      });
    } catch (err) {
      throw fail(err instanceof UnsafeRequestError ? (err.reason === 'timeout' ? 'timeout' : 'blocked') : deadline.aborted ? 'timeout' : 'unavailable', null);
    }
    if (res.status >= 200 && res.status <= 299) {
      await res.body?.cancel().catch(() => {});
      return;
    }
    let code: unknown = null;
    try {
      code = ((await res.json()) as { error?: unknown }).error;
    } catch {
      code = null;
    }
    if (action === 'hangup' && res.status === 409 && code === 'not_in_progress') {
      o.log.info({ integration_id: o.integrationId, channel: 'voice', call_id: callId, outcome: 'already_ended' }, 'voice hangup');
      return;
    }
    throw fail(res.status === 401 ? 'unauthorized' : res.status === 400 ? 'invalid_request' : 'unavailable', res.status);
  }
  return {
    integrationId: o.integrationId,
    from: o.from,
    forward: (callId, signal) => post(callId, 'forward', signal),
    hangup: (callId, signal) => post(callId, 'hangup', signal),
  };
}
