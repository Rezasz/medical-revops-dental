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
}

export interface ChannelProvider {
  channel: Channel;
  integrationId: number;
  /** the practice's own address on the channel: an E.164 number or an email address */
  from: string;
  /** Throws ChannelError. */
  send(to: string, content: SendContent, opts?: SendOptions, signal?: AbortSignal): Promise<{ provider_message_id: string }>;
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
}
