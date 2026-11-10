// The WhatsApp business session: its state, inbound messages and the sender.

import type { IsoTime } from './common.js';

export type WaOwner = 'business';
export type WaSessionStatus = 'unlinked' | 'waiting_qr' | 'linked' | 'logged_out';

export interface WaSessionView {
  owner: WaOwner;
  status: WaSessionStatus;
  /** PNG data URL of the current QR while status is waiting_qr, else null */
  qr_data_url: string | null;
  /** E.164 of the linked account once linked */
  linked_number: string | null;
}

/** A WhatsApp message normalised by the session manager. No Baileys types leak past wa/. */
export interface WaInbound {
  owner: WaOwner;
  wa_message_id: string;
  /** 'user' is a 1:1 chat with a person; everything else is dropped by both pipelines */
  chat_kind: 'user' | 'group' | 'broadcast' | 'status' | 'newsletter' | 'other';
  /** E.164 of the other party in a 1:1 chat, null when it cannot be resolved (e.g. unmapped LID) */
  remote_phone: string | null;
  /** true when sent from the linked account itself */
  from_me: boolean;
  /** message text; null for media without a caption */
  text: string | null;
  media_kind: 'audio' | 'image' | 'video' | 'document' | 'sticker' | 'other' | null;
  timestamp: IsoTime;
  /** A lead's voice note on the business number, downloadable on demand (LD-20); absent otherwise. */
  audio?: WaAudio;
}

export interface WaAudio {
  /** duration and size as WhatsApp reports them, before any download */
  seconds: number | null;
  bytes: number | null;
  mime: string;
  download(): Promise<Buffer>;
}

/** Stored text of a voice note: the tag alone, or the tag, a space and the transcript. */
export const VOICE_NOTE_TAG = '[voice note]';

/** One Baileys session per owner (spec §6). */
export interface WaSessions {
  /** Start (or restart) linking: creates the socket; status becomes waiting_qr until scanned. */
  link(owner: WaOwner): Promise<WaSessionView>;
  /** Current QR as a PNG data URL, or null. */
  qr(owner: WaOwner): string | null;
  status(owner: WaOwner): WaSessionView;
  /** Logs out, deletes DATA_DIR/wa-auth/{owner}, status unlinked. */
  unlink(owner: WaOwner): Promise<WaSessionView>;
  /** At startup: reconnect every owner that has saved auth state. */
  restoreAll(): Promise<void>;
  stopAll(): Promise<void>;
}

export type SendError = 'not_linked' | 'not_on_whatsapp' | 'rate_limited' | 'send_failed';
export type SendResult = { ok: true; wa_message_id: string } | { ok: false; error: SendError };

/** The business number: the only session that ever sends. */
export interface WaSender {
  status(): WaSessionView;
  isOnWhatsApp(phone: string): Promise<boolean>;
  /**
   * Sends to a lead's phone and stores the message (direction out, given author).
   * Checks isOnWhatsApp before the first message to the number and sets attention_reason
   * (not_on_whatsapp) when it is not. Applies typing 1–3 s and the rate limits.
   */
  sendToLead(leadId: number, text: string, author: 'ai' | 'admin' | 'system'): Promise<SendResult>;
  /** Sends to any number without storing or logging the text (PINs, agent handovers, admin alerts). */
  sendToNumber(phone: string, text: string): Promise<SendResult>;
}

export interface WaMeResponse extends WaSessionView {
  /** WA_BUSINESS_NUMBER for the admin, the agent's whatsapp for an agent */
  expected_number: string;
  /** linked_number is set and differs from expected_number */
  mismatch: boolean;
}

export interface WhatsappApi {
  'GET /api/whatsapp/me': { res: WaMeResponse };
  'POST /api/whatsapp/me/link': { res: WaMeResponse };
  'POST /api/whatsapp/me/unlink': { res: WaMeResponse };
}

export const WHATSAPP_ROUTES = [
  'GET /api/whatsapp/me',
  'POST /api/whatsapp/me/link',
  'POST /api/whatsapp/me/unlink',
] as const satisfies readonly (keyof WhatsappApi)[];
