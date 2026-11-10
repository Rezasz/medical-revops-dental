import type { Channel, ConversationActor, ConversationRow, MediaRef, MessageRow } from '../contracts.js';

/** The actor union lives in the contracts barrel, where the later send-gate and inbox contracts reach it. */
export type Actor = ConversationActor;

export interface InboundMessage {
  channel: Channel;
  /** already normalised for the channel: E.164, lower-case email, or an opaque id */
  address: string;
  body: string;
  subject?: string | null;
  media?: MediaRef[];
  provider_message_id?: string | null;
  kind?: 'message' | 'call_turn';
}

export interface InboundResult {
  conversation: ConversationRow;
  /** null for a duplicate: nothing was written */
  message: MessageRow | null;
  created: boolean;
  reopened: boolean;
  duplicate: boolean;
}

/** The code is the whole message: it never carries an address, a name or message text. */
export class ConversationError extends Error {
  override name = 'ConversationError';
  readonly code:
    | 'invalid_address'
    | 'not_found'
    | 'not_staff'
    | 'already_settled'
    | 'unknown_label'
    | 'unknown_team'
    | 'invalid_input';
  constructor(code: ConversationError['code']) {
    super(code);
    this.code = code;
  }
}
