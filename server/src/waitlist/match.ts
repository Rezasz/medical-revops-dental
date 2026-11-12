// Who is offered a freed time, and how a reply reads (plan FD-31), pure. rankCandidates decides which waitlist entries
// may take the time and in what order (spec §6.7's order); readReply reads a whole message as yes, no or neither, so a
// YES is never left to the model.

import type { Slot } from '../contracts.js';
import type { AppointmentType, FreeInterval, WaitlistEntry } from '../integrations/contracts/pms.js';
import { weekdayOf, type LocalDate, type LocalTime } from '../lib/time.js';
import { isSlotAllowed, type SlotContext } from '../scheduling/slots.js';

export interface FreedTime {
  date: LocalDate;
  start: LocalTime;
  end: LocalTime;
  provider_id: string;
  type: AppointmentType;
  /** the patient who cancelled; null for open time */
  patient_id: string | null;
}

export interface PatientFacts {
  mobile: string | null;
  insured: boolean;
  lang: 'en' | 'es';
  /** upcoming, from the mirror */
  visits: { id: string; type: AppointmentType; date: LocalDate; start: LocalTime; status: string }[];
}

/** The later visit to move, else a new booking. */
export interface Candidate {
  entry: WaitlistEntry;
  slot: Slot;
  moves: string | null;
}

const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number): LocalTime => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const statesPreference = (e: WaitlistEntry): boolean => e.preferred_days.length > 0 || e.preferred_from !== null || e.preferred_to !== null;

/** Whether the entry's own preferences leave the slot in: a weekday it names, inside the window it gives. */
function preferencesAllow(e: WaitlistEntry, slot: Pick<Slot, 'date' | 'start' | 'end'>): boolean {
  const day = weekdayOf(slot.date);
  if (e.preferred_days.length > 0 && !(e.preferred_days as readonly string[]).includes(day)) return false;
  if (e.preferred_from !== null && slot.start < e.preferred_from) return false;
  if (e.preferred_to !== null && slot.end > e.preferred_to) return false;
  return true;
}

/**
 * The slot of the entry's type starting at the freed start, inside the freed time, in a free interval of that date and
 * provider that FD-28's rules accept for the type; null when there is none.
 */
function slotFor(freed: FreedTime, type: AppointmentType, free: readonly FreeInterval[], ctx: SlotContext, stated: boolean): Slot | null {
  const rule = ctx.rules.types.find((r) => r.type === type);
  if (!rule) return null;
  const end = toMinutes(freed.start) + rule.minutes;
  if (end > toMinutes(freed.end)) return null;
  const endTime = toTime(end);
  for (const f of free) {
    if (f.date !== freed.date || f.provider_id !== freed.provider_id) continue;
    if (toMinutes(f.start) > toMinutes(freed.start) || end > toMinutes(f.end)) continue;
    const slot: Slot = {
      date: freed.date,
      start: freed.start,
      end: endTime,
      provider_id: f.provider_id,
      operatory_id: f.operatory_id,
      block_id: f.block_id,
      block_kind: f.block_kind,
      matches_preference: stated,
    };
    if (isSlotAllowed(free, slot, type, ctx)) return slot;
  }
  return null;
}

const LIVE_VISIT = (status: string): boolean => status !== 'cancelled';

/**
 * The entries that may take the freed time, best first. An entry qualifies when its provider is none or the freed
 * time's; a slot of its type starting at the freed start fits the freed time and FD-28's rules allow it against `free`
 * (Dentrix's fresh free time for that date and provider); its patient is not the one who cancelled, is in `patients`
 * with a mobile, and has no live visit of that type on or before the freed date; its preferences leave the slot in;
 * and no better-ranked candidate has the same mobile. A later visit of the type is moved (`moves`), never doubled.
 *
 * Ranked: emergency first, then preferences that name the slot's day or time before none, the freed visit's type,
 * this provider asked for before any, insurance on file, the oldest entry, and the id.
 */
export function rankCandidates(
  freed: FreedTime,
  entries: readonly WaitlistEntry[],
  facts: { free: readonly FreeInterval[]; ctx: SlotContext; patients: ReadonlyMap<string, PatientFacts> },
): Candidate[] {
  const qualified: { c: Candidate; p: PatientFacts }[] = [];
  for (const e of entries) {
    if (e.provider_id !== null && e.provider_id !== freed.provider_id) continue;
    if (freed.patient_id !== null && e.patient_id === freed.patient_id) continue;
    const p = facts.patients.get(e.patient_id);
    if (!p || p.mobile === null) continue;
    const ofType = p.visits.filter((v) => v.type === e.appointment_type && LIVE_VISIT(v.status));
    if (ofType.some((v) => v.date <= freed.date)) continue;
    const slot = slotFor(freed, e.appointment_type, facts.free, facts.ctx, statesPreference(e));
    if (!slot || !preferencesAllow(e, slot)) continue;
    const later = [...ofType].sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.id.localeCompare(b.id))[0];
    qualified.push({ c: { entry: e, slot, moves: later?.id ?? null }, p });
  }

  const flag = (b: boolean): number => (b ? 0 : 1);
  qualified.sort(
    (x, y) =>
      flag(x.c.entry.emergency) - flag(y.c.entry.emergency) ||
      flag(statesPreference(x.c.entry)) - flag(statesPreference(y.c.entry)) ||
      flag(x.c.entry.appointment_type === freed.type) - flag(y.c.entry.appointment_type === freed.type) ||
      flag(x.c.entry.provider_id === freed.provider_id) - flag(y.c.entry.provider_id === freed.provider_id) ||
      flag(x.p.insured) - flag(y.p.insured) ||
      Date.parse(x.c.entry.created_at) - Date.parse(y.c.entry.created_at) ||
      (x.c.entry.id < y.c.entry.id ? -1 : x.c.entry.id > y.c.entry.id ? 1 : 0),
  );

  const mobiles = new Set<string>();
  const out: Candidate[] = [];
  for (const { c, p } of qualified) {
    const mobile = p.mobile as string;
    if (mobiles.has(mobile)) continue;
    mobiles.add(mobile);
    out.push(c);
  }
  return out;
}

// Folded: lower case, no accents. "sí" and "si" fold to the same word.
const YES: ReadonlySet<string> = new Set(['yes', 'y', 'yeah', 'yep', 'yes please', 'ok', 'okay', 'sure', 'take it', "i'll take it", 'si', 'claro', 'si por favor']);
const NO: ReadonlySet<string> = new Set(['no', 'nope', 'no thanks', 'no gracias']);
// What answers an offer once the practice has said anything after it: a bare "ok" or "no" may be about that message.
const EXPLICIT_YES: ReadonlySet<string> = new Set(['yes', 'yes please', 'take it', "i'll take it", 'si', 'si por favor']);
const EXPLICIT_NO: ReadonlySet<string> = new Set(['no thanks', 'no gracias']);

const fold = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .replace(/(^|\s)'+|'+(\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The whole message as a yes or a no, or null. It is folded (case and accents), and punctuation and emoji count as
 * spaces; anything else in it ("yes but later?") makes it neither.
 */
export function readReply(text: string): 'yes' | 'no' | null {
  const folded = fold(text);
  if (YES.has(folded)) return 'yes';
  if (NO.has(folded)) return 'no';
  return null;
}

/**
 * readReply with the narrower sets, for a conversation the practice has spoken in since the offer. A sibling export, not
 * an option of readReply, so `texts.map(readReply)` can never pass an array index as one.
 */
export function readExplicitReply(text: string): 'yes' | 'no' | null {
  const folded = fold(text);
  if (EXPLICIT_YES.has(folded)) return 'yes';
  if (EXPLICIT_NO.has(folded)) return 'no';
  return null;
}
