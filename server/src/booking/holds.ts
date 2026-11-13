// The 10-minute hold (FD-69, D15): our own row, never a Dentrix write. Every availability read of a booker goes through
// freeWithoutHolds, the one seam that takes open holds out of Dentrix's free time (the finder, FD-29's re-validation,
// FD-31's candidate and YES re-reads, the YES itself). createHold re-reads that free time, then in one IMMEDIATE
// transaction re-checks the overlap with open holds, counts the limits, writes the hold, opens the SMS thread, its
// event, the web request and the attribution; then the system texts HOLD_CONFIRM through the gate. Nobody replying is
// the end of it (D18): the sweep expires the hold, sends nothing, and nulls the person's fields 24 hours after it
// closes. Every time here is practice time, written and read on that one clock. Logs carry hold ids, states and codes.

import { randomBytes } from 'node:crypto';
import { whenLabel } from '../actions/slots.js';
import type { ConnectorErrorCode, ConnectorResult } from '../connectors/client.js';
import type { ToolInput, ToolOutput } from '../connectors/roles.js';
import { PRACTICE_TIME_ZONE, type Attribution, type IsoTime } from '../contracts.js';
import { addEvent } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { conversationFor, sendThroughGate } from '../gate/gate.js';
import type { AppointmentType, FreeInterval } from '../integrations/contracts/pms.js';
import { now as clockNow } from '../lib/clock.js';
import { zonedInstant, type LocalDate, type LocalTime } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import { isSlotAllowed, type SlotContext } from '../scheduling/slots.js';
import { daySalt, markOf, parseAttribution, practiceDay, recordAttribution } from '../site/store.js';
import { bookingText } from './texts.js';
import { openWebRequest, webClientRef } from './webRequests.js';

export interface HoldSpan {
  date: LocalDate;
  start: LocalTime;
  end: LocalTime;
  provider_id: string;
}
export type HeldSlot = HoldSpan & { type: AppointmentType };
export interface HoldPerson {
  first_name: string;
  last_name: string;
  date_of_birth: LocalDate;
  /** E.164 */
  phone: string;
  email?: string;
}
export interface HoldRow extends HeldSlot {
  id: number;
  public_id: string;
  state: string;
  expires_at: IsoTime;
  conversation_id: number;
}

/** Every column, as the responder and the routes read a hold. */
export interface HoldRecord extends HoldRow {
  source: 'site' | 'embed' | 'chat';
  lang: string;
  phone: string | null;
  first_name: string | null;
  last_name: string | null;
  date_of_birth: string | null;
  email: string | null;
  page_id: number | null;
  origin_conversation_id: number | null;
  message_id: number | null;
  appointment_id: string | null;
  created_at: IsoTime;
  closed_at: IsoTime | null;
}

export type HoldFailure = 'slot_taken' | 'limit' | 'no_pms' | ConnectorErrorCode;

/** How long a hold waits for its YES, in practice time. */
const HOLD_MS = 10 * 60_000;
/** A closed hold keeps the person's fields this long, then they are nulled. */
const SCRUB_AFTER_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
export const SWEEP_EVERY_MS = 60_000;
const SYSTEM: Actor = { kind: 'system' };

// The limits (spec §6.9), all counted from booking_holds in the transaction that writes the hold.
const PER_NUMBER_OPEN = 1;
const PER_NUMBER_DAY = 3;
const PER_IP_OPEN = 2;
const PER_IP_HOUR = 5;
const PER_IP_DAY = 20;
const PRACTICE_OPEN = 20;
const PRACTICE_DAY = 200;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);
const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// ───────────── the seam ─────────────

/** Pure: each hold cut out of its own provider's free time on its own date. Touching is not overlapping. */
export function subtractHolds(free: readonly FreeInterval[], holds: readonly HoldSpan[]): FreeInterval[] {
  const out: FreeInterval[] = [];
  for (const f of free) {
    let pieces = [{ start: f.start, end: f.end }];
    for (const h of holds) {
      if (h.date !== f.date || h.provider_id !== f.provider_id) continue;
      pieces = pieces.flatMap((p) =>
        h.end <= p.start || h.start >= p.end
          ? [p]
          : [...(h.start > p.start ? [{ start: p.start, end: h.start }] : []), ...(h.end < p.end ? [{ start: h.end, end: p.end }] : [])],
      );
    }
    for (const p of pieces) out.push({ ...f, start: p.start, end: p.end });
  }
  return out;
}

/** Open holds are pending or claimed, and not past their expires_at on the practice clock. */
const OPEN = "state IN ('pending', 'claimed') AND expires_at > ?";

function openHolds(db: Db, at: Date, q: { from: LocalDate; to: LocalDate; provider_id?: string | undefined; except?: number | undefined }): HoldSpan[] {
  return db
    .prepare(
      `SELECT date, start, end, provider_id FROM booking_holds WHERE ${OPEN} AND date BETWEEN ? AND ?
         AND (? IS NULL OR provider_id = ?) AND (? IS NULL OR id != ?)`,
    )
    .all(at.toISOString(), q.from, q.to, q.provider_id ?? null, q.provider_id ?? null, q.except ?? null, q.except ?? null) as HoldSpan[];
}

/**
 * Dentrix's free time with every open hold taken out (except `except_hold`, the hold being booked): the one read every
 * booker's availability goes through. Pieces shorter than `min_minutes` are dropped, as Dentrix drops them.
 */
export async function freeWithoutHolds(
  deps: Pick<AppDeps, 'db' | 'connectors'>,
  args: ToolInput<'pms', 'get_availability'> & { except_hold?: number },
  signal?: AbortSignal,
): Promise<ConnectorResult<ToolOutput<'pms', 'get_availability'>>> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) return { ok: false, code: 'unavailable' };
  const { except_hold: except, ...query } = args;
  const read = await pms.call('get_availability', query, signal);
  if (!read.ok) return read;
  // Read after Dentrix answers: a hold written while we waited is taken out too.
  const holds = openHolds(deps.db, clockNow(), { from: query.from, to: query.to, provider_id: query.provider_id, except });
  const min = query.min_minutes ?? 15;
  const free = subtractHolds(read.value.free, holds).filter((f) => toMinutes(f.end) - toMinutes(f.start) >= min);
  return { ok: true, value: { free } };
}

/**
 * The free interval in which the span is a time findSlots could offer for the type, or null. A hold names no room or
 * block, so each interval of the provider that covers the span is tried with FD-29's isSlotAllowed.
 */
export function allowedInterval(free: readonly FreeInterval[], slot: HeldSlot, ctx: SlotContext): FreeInterval | null {
  for (const f of free) {
    if (f.date !== slot.date || f.provider_id !== slot.provider_id || f.start > slot.start || f.end < slot.end) continue;
    if (isSlotAllowed(free, { ...slot, operatory_id: f.operatory_id, block_id: f.block_id }, slot.type, ctx)) return f;
  }
  return null;
}

// ───────────── reading holds ─────────────

export function holdById(db: Db, id: number): HoldRecord | null {
  return (db.prepare('SELECT * FROM booking_holds WHERE id = ?').get(id) as HoldRecord | undefined) ?? null;
}

export function holdByPublicId(db: Db, publicId: string): HoldRecord | null {
  return (db.prepare('SELECT * FROM booking_holds WHERE public_id = ?').get(publicId) as HoldRecord | undefined) ?? null;
}

const rowOf = (h: HoldRecord): HoldRow => ({
  id: h.id,
  public_id: h.public_id,
  state: h.state,
  type: h.type,
  date: h.date,
  start: h.start,
  end: h.end,
  provider_id: h.provider_id,
  expires_at: h.expires_at,
  conversation_id: h.conversation_id,
});

// ───────────── limits ─────────────

/** Whether one more hold would pass a limit: per number, per IP mark, for the practice; the day is the practice's. */
function overLimit(db: Db, o: { phone: string; ipMark: Buffer | null; at: Date }): boolean {
  const at = o.at.toISOString();
  const dayStart = zonedInstant(practiceDay(o.at), '00:00', PRACTICE_TIME_ZONE).toISOString();
  const hourAgo = new Date(o.at.getTime() - HOUR_MS).toISOString();
  const count = (where: string, ...args: unknown[]): number => db.prepare(`SELECT COUNT(*) FROM booking_holds WHERE ${where}`).pluck().get(...args) as number;
  if (count(`phone = ? AND ${OPEN}`, o.phone, at) >= PER_NUMBER_OPEN) return true;
  if (count('phone = ? AND created_at >= ?', o.phone, dayStart) >= PER_NUMBER_DAY) return true;
  if (o.ipMark !== null) {
    if (count(`ip_mark = ? AND ${OPEN}`, o.ipMark, at) >= PER_IP_OPEN) return true;
    if (count('ip_mark = ? AND created_at > ?', o.ipMark, hourAgo) >= PER_IP_HOUR) return true;
    if (count('ip_mark = ? AND created_at >= ?', o.ipMark, dayStart) >= PER_IP_DAY) return true;
  }
  return count(OPEN, at) >= PRACTICE_OPEN || count('created_at >= ?', dayStart) >= PRACTICE_DAY;
}

/** The IP as the hold keeps it: FD-67's daily-salted mark, never the IP itself. */
const ipMarkOf = (db: Db, ip: string | undefined, at: Date): Buffer | null => (ip === undefined ? null : markOf(daySalt(db, practiceDay(at)), `hold\n${ip}`));

/** The limits read before Dentrix is asked, so a caller over one costs nothing; createHold counts again as it writes. */
export function holdLimited(db: Db, o: { phone: string; ip?: string }): boolean {
  const at = clockNow();
  return overLimit(db, { phone: o.phone, ipMark: ipMarkOf(db, o.ip, at), at });
}

// ───────────── creating ─────────────

/** A chat hold carries what brought its chat: the origin conversation's latest attribution. */
function originAttribution(db: Db, conversationId: number): Attribution {
  const row = db
    .prepare('SELECT utm_source, utm_medium, utm_campaign, click_id FROM attributions WHERE conversation_id = ? ORDER BY id DESC LIMIT 1')
    .get(conversationId) as Record<string, unknown> | undefined;
  return parseAttribution(row ?? null);
}

/**
 * Everything createHold checks before it writes: a practice system, the limits, and the time still one findSlots could
 * offer, read fresh with open holds taken out. hold_slot's dry run stops here.
 */
export async function holdCheck(
  deps: Pick<AppDeps, 'db' | 'log' | 'connectors'>,
  h: { slot: HeldSlot; phone: string; ip?: string },
  signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; code: HoldFailure }> {
  const { db, log } = deps;
  const pms = deps.connectors.forRole('pms');
  if (!pms) return { ok: false, code: 'no_pms' };
  if (holdLimited(db, { phone: h.phone, ...(h.ip !== undefined ? { ip: h.ip } : {}) })) return { ok: false, code: 'limit' };
  const rules = getSchedulingRules(db, log);
  const rule = rules.types.find((r) => r.type === h.slot.type);
  if (!rule) return { ok: false, code: 'slot_taken' };
  const { slot } = h;
  const [free, providers] = await Promise.all([
    freeWithoutHolds(deps, { from: slot.date, to: slot.date, provider_id: slot.provider_id, min_minutes: rule.minutes }, signal),
    pms.call('list_providers', {}, signal),
  ]);
  if (!free.ok) return { ok: false, code: free.code };
  if (!providers.ok) return { ok: false, code: providers.code };
  const ctx: SlotContext = { rules, profile: getPracticeProfile(db, log), providers: providers.value.providers, now: clockNow() };
  return allowedInterval(free.value.free, slot, ctx) ? { ok: true } : { ok: false, code: 'slot_taken' };
}

export async function createHold(
  deps: AppDeps,
  h: {
    slot: HeldSlot;
    person: HoldPerson;
    source: 'site' | 'embed' | 'chat';
    ip?: string;
    page_id?: number;
    origin_conversation_id?: number;
    lang: 'en' | 'es';
    utm?: Attribution;
  },
): Promise<{ ok: true; hold: HoldRow } | { ok: false; code: HoldFailure }> {
  const { db, log } = deps;
  const { slot } = h;
  const checked = await holdCheck(deps, { slot, phone: h.person.phone, ...(h.ip !== undefined ? { ip: h.ip } : {}) });
  if (!checked.ok) return checked;

  const at = clockNow();
  const ipMark = ipMarkOf(db, h.ip, at);
  const made = db
    .transaction((): { ok: true; id: number; conversationId: number; requestId: number } | { ok: false; code: 'slot_taken' | 'limit' } => {
      const atIso = at.toISOString();
      // Another hold written since the read above: the first one keeps the time.
      const overlap = db.prepare(`SELECT 1 FROM booking_holds WHERE ${OPEN} AND date = ? AND provider_id = ? AND start < ? AND end > ?`).get(atIso, slot.date, slot.provider_id, slot.end, slot.start);
      if (overlap) return { ok: false, code: 'slot_taken' };
      if (overLimit(db, { phone: h.person.phone, ipMark, at })) return { ok: false, code: 'limit' };
      const { conversation } = conversationFor(deps, { channel: 'sms', address: h.person.phone }, SYSTEM);
      const id = Number(
        db
          .prepare(
            `INSERT INTO booking_holds (public_id, state, source, type, date, start, end, provider_id, lang, phone, first_name, last_name, date_of_birth,
               email, ip_mark, page_id, conversation_id, origin_conversation_id, created_at, expires_at)
             VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `bh_${randomBytes(16).toString('base64url')}`,
            h.source,
            slot.type,
            slot.date,
            slot.start,
            slot.end,
            slot.provider_id,
            h.lang,
            h.person.phone,
            h.person.first_name,
            h.person.last_name,
            h.person.date_of_birth,
            h.person.email ?? null,
            ipMark,
            h.page_id ?? null,
            conversation.id,
            h.origin_conversation_id ?? null,
            atIso,
            new Date(at.getTime() + HOLD_MS).toISOString(),
          ).lastInsertRowid,
      );
      addEvent(db, conversation.id, 'booking_hold', { hold: id, date: slot.date, start: slot.start }, SYSTEM, atIso);
      const requestId = openWebRequest(db, 'booking', conversation.id);
      const utm = h.source === 'chat' && h.origin_conversation_id !== undefined ? originAttribution(db, h.origin_conversation_id) : parseAttribution(h.utm ?? null);
      if (Object.keys(utm).length > 0) recordAttribution(db, { source: 'booking', conversation_id: conversation.id, ref: String(id), page_id: h.page_id ?? null, ...utm });
      return { ok: true, id, conversationId: conversation.id, requestId };
    })
    .immediate();
  if (!made.ok) {
    log.info({ source: h.source, code: made.code }, 'booking hold refused');
    return made;
  }

  // The number is unverified: the text says what it is for and to ignore it otherwise. Whatever the gate decides, the
  // caller answers the same (D17); only a text that went out can be answered with YES.
  const profile = getPracticeProfile(db, log);
  const body = bookingText('HOLD_CONFIRM', h.lang, { practice: profile.name, when: whenLabel(slot, h.lang) });
  let outcome = 'error';
  try {
    const d = await sendThroughGate(deps, { conversationId: made.conversationId, content: { body }, author: SYSTEM, kind: 'proactive', client_ref: webClientRef(made.requestId) });
    outcome = d.outcome === 'blocked' ? `blocked:${d.reason}` : d.outcome;
    if (d.outcome === 'sent') db.prepare('UPDATE booking_holds SET message_id = ? WHERE id = ?').run(d.message.id, made.id);
  } catch (err) {
    // noqa: BLE001 — the hold stands and expires on its own; the answer is the same either way. Class only.
    log.warn({ hold_id: made.id, err_class: classOf(err) }, 'booking hold text failed');
  }
  log.info({ hold_id: made.id, state: 'pending', source: h.source, text: outcome }, 'booking hold');
  return { ok: true, hold: rowOf(holdById(db, made.id) as HoldRecord) };
}

// ───────────── the sweep ─────────────

/** Past-due pending holds turn expired (nothing is sent), and closed holds lose the person's fields after 24 hours. */
export function sweepHolds(deps: Pick<AppDeps, 'db' | 'log'>, now: Date): { expired: number; scrubbed: number } {
  const { db } = deps;
  const at = now.toISOString();
  return db
    .transaction(() => {
      const expired = db.prepare("UPDATE booking_holds SET state = 'expired', closed_at = ? WHERE state = 'pending' AND expires_at <= ?").run(at, at).changes;
      const scrubbed = db
        .prepare(
          `UPDATE booking_holds SET first_name = NULL, last_name = NULL, date_of_birth = NULL, phone = NULL, email = NULL
            WHERE closed_at IS NOT NULL AND closed_at <= ?
              AND (first_name IS NOT NULL OR last_name IS NOT NULL OR date_of_birth IS NOT NULL OR phone IS NOT NULL OR email IS NOT NULL)`,
        )
        .run(new Date(now.getTime() - SCRUB_AFTER_MS).toISOString()).changes;
      return { expired, scrubbed };
    })
    .immediate();
}

/**
 * The sweep every minute (startBackgroundJobs). On start, a claim the last process held while it stopped goes back to
 * pending, so the next YES replays its booking under the same key rather than leaving the time held.
 */
export function startHoldSweep(deps: Pick<AppDeps, 'db' | 'log'>, everyMs = SWEEP_EVERY_MS): { stop(): void } {
  try {
    const released = deps.db.prepare("UPDATE booking_holds SET state = 'pending' WHERE state = 'claimed'").run().changes;
    if (released > 0) deps.log.info({ released }, 'booking holds released');
  } catch (err) {
    // noqa: BLE001 — a failure here must not stop the job starting; a held claim waits for the next start. Class only.
    deps.log.error({ err_class: classOf(err) }, 'booking hold release failed');
  }
  const timer = setInterval(() => {
    try {
      const swept = sweepHolds(deps, clockNow());
      if (swept.expired > 0 || swept.scrubbed > 0) deps.log.info(swept, 'booking hold sweep');
    } catch (err) {
      // noqa: BLE001 — the next minute's sweep tries again. Class only.
      deps.log.error({ err_class: classOf(err) }, 'booking hold sweep failed');
    }
  }, everyMs);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}
