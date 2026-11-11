// Signed slots (spec §6.6 "Scheduling actions enforce the rules"): the model never books a raw time. find_slots hands it
// opaque ids, each the base64url of a canonical JSON payload and of its HMAC-SHA256 under a key derived from
// SETTINGS_KEY; book_slot and reschedule_visit take nothing else. An id is bound to its conversation and visit type and
// lives 30 minutes of real time. Nothing here logs: a key, a signature or a payload never leaves this module except
// as the id itself.

import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppointmentType, LocalDate, LocalTime } from '../integrations/contracts/pms.js';
import { weekdayOf, type Weekday } from '../lib/time.js';

export interface SignedSlot {
  v: 1;
  conversation_id: number;
  type: AppointmentType;
  date: LocalDate;
  start: LocalTime;
  end: LocalTime;
  provider_id: string;
  operatory_id: string;
  block_id: string;
  expires_ms: number;
}

/** How long an offered slot id stays good, in real time (never the demo clock). */
export const SLOT_TTL_MS = 30 * 60_000;
// Far longer than any real id (about 300 characters); anything bigger is refused before it is decoded.
const MAX_ID_LENGTH = 1024;
const B64URL = /^[A-Za-z0-9_-]+$/;

const signedSlotSchema = z.strictObject({
  v: z.literal(1),
  // An unsaved dry-run subject signs with its negative id (FD-34's −session id); verifySlot binds a slot to the caller's id, and no stored conversation's id is negative.
  conversation_id: z.number().int().refine((n) => n !== 0),
  type: AppointmentType,
  date: LocalDate,
  start: LocalTime,
  end: LocalTime,
  provider_id: z.string().min(1).max(64),
  operatory_id: z.string().min(1).max(64),
  block_id: z.string().min(1).max(64),
  expires_ms: z.number().int().nonnegative(),
});

/** HKDF-SHA256 of the settings key with info `slot-signing`: 32 bytes used for nothing else. */
export function slotKey(settingsKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', settingsKey, Buffer.alloc(0), 'slot-signing', 32));
}

/** The payload in one fixed key order, so one slot always signs the same bytes. */
function canonical(s: SignedSlot): string {
  return JSON.stringify({
    v: s.v,
    conversation_id: s.conversation_id,
    type: s.type,
    date: s.date,
    start: s.start,
    end: s.end,
    provider_id: s.provider_id,
    operatory_id: s.operatory_id,
    block_id: s.block_id,
    expires_ms: s.expires_ms,
  });
}

const mac = (key: Buffer, payload: Buffer): Buffer => createHmac('sha256', key).update(payload).digest();

export function signSlot(key: Buffer, s: SignedSlot): string {
  const payload = Buffer.from(canonical(s), 'utf8');
  return `${payload.toString('base64url')}.${mac(key, payload).toString('base64url')}`;
}

/** The base64url text decoded, or null when it is not the one canonical encoding of its bytes. */
function decode(part: string): Buffer | null {
  if (!B64URL.test(part)) return null;
  const bytes = Buffer.from(part, 'base64url');
  return bytes.toString('base64url') === part ? bytes : null;
}

/**
 * The slot an id was signed for, or null: malformed, tampered, signed with another key, for another conversation, or
 * expired all read the same. The signature is compared in constant time before the payload is read.
 */
export function verifySlot(key: Buffer, slotId: string, conversationId: number, nowMs: number): SignedSlot | null {
  if (typeof slotId !== 'string' || slotId.length > MAX_ID_LENGTH) return null;
  const parts = slotId.split('.');
  if (parts.length !== 2) return null;
  const payload = decode(parts[0]!);
  const given = decode(parts[1]!);
  if (!payload || !given) return null;
  const wanted = mac(key, payload);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.toString('utf8'));
  } catch {
    return null;
  }
  const slot = signedSlotSchema.safeParse(parsed);
  if (!slot.success) return null;
  const s = slot.data as SignedSlot;
  if (canonical(s) !== payload.toString('utf8')) return null;
  if (s.conversation_id !== conversationId) return null;
  if (!(nowMs < s.expires_ms)) return null;
  return s;
}

// ───────────── labels ─────────────
// Fixed tables rather than Intl, so a label reads the same on every Node build and never depends on the host's ICU.

const EN_DAYS: Record<Weekday, string> = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };
const ES_DAYS: Record<Weekday, string> = { sun: 'dom', mon: 'lun', tue: 'mar', wed: 'mié', thu: 'jue', fri: 'vie', sat: 'sáb' };
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const ES_MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sept', 'oct', 'nov', 'dic'] as const;

/** 'Tue, Nov 17 at 9:00 AM' / 'mar 17 nov a las 9:00 a. m.' */
export function whenLabel(s: Pick<SignedSlot, 'date' | 'start'>, lang: 'en' | 'es' = 'en'): string {
  const month = Number(s.date.slice(5, 7)) - 1;
  const day = Number(s.date.slice(8, 10));
  const hour = Number(s.start.slice(0, 2));
  const minute = s.start.slice(3, 5);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const weekday = weekdayOf(s.date);
  if (lang === 'es') {
    const half = hour < 12 ? 'a. m.' : 'p. m.';
    // Spanish says "a la una" but "a las dos".
    const at = h12 === 1 ? 'a la' : 'a las';
    return `${ES_DAYS[weekday]} ${day} ${ES_MONTHS[month]} ${at} ${h12}:${minute} ${half}`;
  }
  return `${EN_DAYS[weekday]}, ${EN_MONTHS[month]} ${day} at ${h12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** 'Tue, Nov 17 at 9:00 AM with Dr. Vale' / 'mar 17 nov a las 9:00 a. m. con Dr. Vale' */
export function slotLabel(s: Pick<SignedSlot, 'date' | 'start'>, providerName: string, lang: 'en' | 'es' = 'en'): string {
  const when = whenLabel(s, lang);
  const name = providerName.trim();
  if (!name) return when;
  return `${when} ${lang === 'es' ? 'con' : 'with'} ${name}`;
}
