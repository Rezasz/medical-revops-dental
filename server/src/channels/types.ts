// One provider interface for every channel (spec §6.3). Only the send gate (FD-16) calls `send`.

import type { Channel, ChannelErrorCode, IsoTime, MediaRef } from '../contracts.js';

export interface SendContent {
  body: string;
  /** email only; required there */
  subject?: string | null;
}

export interface SendOptions {
  /** the caller's own id for the message, passed through to the provider */
  client_ref?: string;
  /** email threading: the Message-ID being answered and the thread's earlier ones */
  in_reply_to?: string | null;
  references?: readonly string[];
  /** voice only: the live call to speak into; without it a voice send is a dial */
  call_id?: string;
}

export interface ChannelProvider {
  channel: Channel;
  integrationId: number;
  /** the practice's own address on the channel: an E.164 number or an email address */
  from: string;
  /** Throws ChannelError. */
  send(to: string, content: SendContent, opts?: SendOptions, signal?: AbortSignal): Promise<{ provider_message_id: string }>;
}

/**
 * A voice provider's call control (FD-64): putting a live call through to the front desk, and hanging up. It sends
 * nothing to the patient, so it sits beside the gate rather than behind it; only `calls/` asks for it. Throws
 * ChannelError, except that hanging up a call that has already ended resolves.
 */
export interface VoiceControl {
  /** the voice channel's integration, for the webhook's logs; and the practice's number, which inbound calls are to */
  readonly integrationId: number;
  readonly from: string;
  forward(callId: string, signal?: AbortSignal): Promise<void>;
  hangup(callId: string, signal?: AbortSignal): Promise<void>;
}

/** A send that failed. The code is the whole message: never a key, an address or message text. */
export class ChannelError extends Error {
  override name = 'ChannelError';
  constructor(readonly code: ChannelErrorCode) {
    super(code);
  }
}

/** An inbound message as every channel hands it on: addresses normalised, the provider's id for duplicates. */
export interface NormalizedInbound {
  channel: Channel;
  from: string;
  to: string;
  body: string;
  subject: string | null;
  media: MediaRef[];
  provider_message_id: string;
  received_at: IsoTime;
  /** a caller's turn in a call (FD-64); a message when absent */
  kind?: 'message' | 'call_turn';
}
