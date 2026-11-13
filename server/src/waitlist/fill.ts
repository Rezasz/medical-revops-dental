// The cancellation fill (plan FD-31; spec §6.7 "Cancellation fill", §11 "Cancellation → fill the gap"). A visit
// cancelled in Dentrix, seen in FD-18's mirror, becomes a fill: its time is offered by text, a round at a time, to the
// best waitlist matches (match.ts). offers.ts books the first YES. The sweep starts fills, sends and resumes rounds,
// expires offers, closes fills that come to nothing and takes a booked patient off the waitlist. Every offer goes out
// through the gate as the workflow's proactive send. Logs carry fill and offer ids, states and error classes only.

import { z } from 'zod';
import { slotLabel } from '../actions/slots.js';
import { getScenario } from '../assistant/scenarios.js';
import { freeWithoutHolds } from '../booking/holds.js';
import type { ConnectorErrorCode, RoleClient } from '../connectors/client.js';
import { PRACTICE_TIME_ZONE, type ConversationRow, type FillSettings, type FillState, type FillView, type OfferState, type Slot } from '../contracts.js';
import { assistantActive } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import { getCrmPatient } from '../crm/read.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { conversationFor, outreachPaused, sendThroughGate } from '../gate/gate.js';
import { inSendWindow, nextWindowStart } from '../gate/window.js';
import { AppointmentType, type WaitlistEntry } from '../integrations/contracts/pms.js';
import { now as clockNow } from '../lib/clock.js';
import { localParts, zonedInstant, type LocalDate } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import type { SlotContext } from '../scheduling/slots.js';
import { rankCandidates, type Candidate, type FreedTime, type PatientFacts } from './match.js';
import { fillText } from './texts.js';

const SETTINGS_KEY = 'waitlist_fill';
/** When fills began: a visit cancelled before it is never offered. startFillSweep sets it when the job starts. */
const SINCE_KEY = 'waitlist_fill_since';
const SCENARIO_KEY = 'cancellation_fill';
export const WORKFLOW_KEY = 'waitlist_offer';
export const WORKFLOW_ACTOR: Actor = { kind: 'workflow', key: WORKFLOW_KEY };
export const SWEEP_INTERVAL_MS = 30_000;
/**
 * A round sends nothing while one of its candidates' SMS conversations holds a patient message newer than the
 * practice's latest one and younger than this: FD-30's 6 s debounce plus its 60 s turn, with margin. An offer sent there
 * would become the practice's latest message, so FD-30's input floor would pass over the patient's message and the turn
 * would skip with no_input (no card's message, the 911 included); and gate rule 3 would make any answer to it proactive,
 * behind the day's one proactive send, which the offer had just used.
 */
export const UNANSWERED_HOLD_MS = 2 * 60_000;
const MINUTE_MS = 60_000;

export const DEFAULT_FILL_SETTINGS: FillSettings = { offers_per_round: 3, max_rounds: 2, offer_minutes: 60, min_lead_minutes: 60 };

const settingsSchema = z.strictObject({
  offers_per_round: z.number().int().min(1).max(10),
  max_rounds: z.number().int().min(1).max(5),
  offer_minutes: z.number().int().min(5).max(24 * 60),
  min_lead_minutes: z.number().int().min(0).max(2 * 24 * 60),
});

export interface FillRow {
  id: number;
  ref: string;
  appointment_id: string | null;
  patient_id: string | null;
  date: string;
  start: string;
  end: string;
  provider_id: string;
  type: AppointmentType;
  state: FillState;
  reason: string | null;
  round: number;
  retry_at: string | null;
  booked_appointment_id: string | null;
  entry_removed: number;
  entries: string | null;
  created_at: string;
  updated_at: string;
}

export interface OfferRow {
  id: number;
  fill_id: number;
  entry_id: string;
  patient_id: string;
  conversation_id: number | null;
  round: number;
  rank: number;
  slot: string;
  moves: string | null;
  lang: string;
  state: OfferState;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

type Counts = { offered: number; closed: number };
const NONE: Counts = { offered: 0, closed: 0 };
const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

// ───────────── settings ─────────────

function readSetting(db: Db, key: string): unknown {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(key) as string | undefined;
  if (value === undefined) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

function writeSetting(db: Db, key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}

/** The saved settings, or a fresh copy of the default when none are saved or the saved ones do not validate. */
export function getFillSettings(db: Db): FillSettings {
  const parsed = settingsSchema.safeParse(readSetting(db, SETTINGS_KEY));
  return parsed.success ? parsed.data : { ...DEFAULT_FILL_SETTINGS };
}

/** Validates, then saves. Throws on invalid settings and saves nothing. */
export function saveFillSettings(db: Db, s: FillSettings): void {
  writeSetting(db, SETTINGS_KEY, settingsSchema.parse(s));
}

/** When fills began; the first call sets it to now. */
function fillsSince(db: Db, at: string): string {
  const saved = readSetting(db, SINCE_KEY);
  if (typeof saved === 'string' && Number.isFinite(Date.parse(saved))) return saved;
  writeSetting(db, SINCE_KEY, at);
  return at;
}

function scenarioAuto(db: Db): boolean {
  const s = getScenario(db, SCENARIO_KEY);
  return s !== null && s.enabled && s.policy === 'auto';
}

// ───────────── rows ─────────────

export function fillById(db: Db, id: number): FillRow | null {
  return (db.prepare('SELECT * FROM waitlist_fills WHERE id = ?').get(id) as FillRow | undefined) ?? null;
}

export function offerById(db: Db, id: number): OfferRow | null {
  return (db.prepare('SELECT * FROM waitlist_offers WHERE id = ?').get(id) as OfferRow | undefined) ?? null;
}

/** A fill whose YES is being booked: one of its offers is accepted while it is still offering. */
export function isClaimed(db: Db, fillId: number): boolean {
  return db.prepare("SELECT 1 FROM waitlist_offers WHERE fill_id = ? AND state = 'accepted'").get(fillId) !== undefined;
}

const openOffers = (db: Db, fillId: number): number =>
  db.prepare("SELECT COUNT(*) FROM waitlist_offers WHERE fill_id = ? AND state IN ('sent', 'accepted')").pluck().get(fillId) as number;

export const freedOf = (f: Pick<FillRow, 'date' | 'start' | 'end' | 'provider_id' | 'type' | 'patient_id'>): FreedTime => ({
  date: f.date,
  start: f.start,
  end: f.end,
  provider_id: f.provider_id,
  type: f.type,
  patient_id: f.patient_id,
});

/** The offered slot, with the visit type it was found for (the entry's, which a booking writes). */
export type OfferedSlot = Slot & { type: AppointmentType };
export const slotOf = (o: Pick<OfferRow, 'slot'>): OfferedSlot => JSON.parse(o.slot) as OfferedSlot;
const slotStartMs = (f: Pick<FillRow, 'date' | 'start'>): number => zonedInstant(f.date, f.start, PRACTICE_TIME_ZONE).getTime();
const leadPassed = (f: FillRow, s: FillSettings, nowMs: number): boolean => nowMs >= slotStartMs(f) - s.min_lead_minutes * MINUTE_MS;

/**
 * Closes the fill when it is still offering, and its other sent offers with it: `taken` when the time was booked (here
 * or elsewhere), `expired` otherwise. Their patients hear it only if they reply. Statements only: it joins the caller's
 * transaction. True when this call closed it.
 */
export function closeFillIn(
  db: Db,
  fillId: number,
  state: Exclude<FillState, 'offering'>,
  o: { reason?: string | null; bookedAppointmentId?: string | null; at: string },
): boolean {
  const changed = db
    .prepare(
      "UPDATE waitlist_fills SET state = ?, reason = ?, booked_appointment_id = coalesce(?, booked_appointment_id), retry_at = NULL, updated_at = ? WHERE id = ? AND state = 'offering'",
    )
    .run(state, state === 'unfilled' ? (o.reason ?? null) : null, o.bookedAppointmentId ?? null, o.at, fillId).changes;
  if (changed === 0) return false;
  const closing = state === 'filled' || o.reason === 'taken_elsewhere' ? 'taken' : 'expired';
  db.prepare("UPDATE waitlist_offers SET state = ?, updated_at = ? WHERE fill_id = ? AND state = 'sent'").run(closing, o.at, fillId);
  return true;
}

function closeFill(deps: Pick<AppDeps, 'db' | 'log'>, fillId: number, reason: 'no_match' | 'too_late' | 'no_pms'): number {
  const closed = deps.db.transaction(() => closeFillIn(deps.db, fillId, 'unfilled', { reason, at: clockNow().toISOString() })).immediate();
  if (closed) deps.log.info({ fill_id: fillId, state: 'unfilled', reason }, 'waitlist fill');
  return closed ? 1 : 0;
}

function setOfferState(db: Db, offerId: number, state: OfferState): void {
  db.prepare('UPDATE waitlist_offers SET state = ?, updated_at = ? WHERE id = ?').run(state, clockNow().toISOString(), offerId);
}

// ───────────── one fill at a time ─────────────

// Fills a round is being sent for in this process: the sweep and startFill never work on one fill at once.
const working = new WeakMap<Db, Set<number>>();

function startWork(db: Db, fillId: number): boolean {
  let set = working.get(db);
  if (!set) working.set(db, (set = new Set()));
  if (set.has(fillId)) return false;
  set.add(fillId);
  return true;
}

function endWork(db: Db, fillId: number): void {
  working.get(db)?.delete(fillId);
}

// ───────────── candidates ─────────────

/** What the mirror knows of a waitlist entry's patient; null when it holds no such patient. */
function factsOf(db: Db, patientId: string, today: LocalDate): PatientFacts | null {
  const p = getCrmPatient(db, patientId);
  if (!p) return null;
  const visits = db
    .prepare("SELECT id, type, date, start, status FROM crm_appointments WHERE patient_id = ? AND date >= ? AND status != 'cancelled' ORDER BY date, start, id")
    .all(patientId, today) as PatientFacts['visits'];
  return { mobile: p.phone, insured: p.insurance_carrier !== null, lang: p.preferred_language === 'es' ? 'es' : 'en', visits };
}

// Whole rows: FD-14's assistantActive reads the assistant's state and its pause end.
const smsThreads = (db: Db, mobile: string) =>
  db.prepare("SELECT * FROM conversations WHERE kind = 'patient' AND channel = 'sms' AND address = ?").all(mobile) as ConversationRow[];

/** Rule 2a's hold: an SMS conversation at the mobile whose patient's latest message no practice message has answered yet, and is young. */
function unansweredAt(db: Db, mobile: string, nowMs: number): boolean {
  return smsThreads(db, mobile).some((t) => {
    if (t.last_inbound_at === null) return false;
    const inbound = Date.parse(t.last_inbound_at);
    const answered = t.last_outbound_at !== null && Date.parse(t.last_outbound_at) >= inbound;
    return !answered && nowMs - inbound < UNANSWERED_HOLD_MS;
  });
}

/**
 * Finding 5 (PM consult 16): an SMS conversation at the mobile where the assistant may not act now, by FD-14's
 * assistantActive: switched off, or paused until a time not yet come (a 911 or other hand-off). A pause that has run
 * out does not count. An offer there would text a patient staff have taken over.
 */
const assistantInactiveAt = (db: Db, mobile: string, at: string): boolean => smsThreads(db, mobile).some((t) => !assistantActive(t, at));

interface Found {
  ranked: Candidate[];
  patients: Map<string, PatientFacts>;
  names: Record<string, string>;
  ctx: SlotContext;
}

/**
 * The fill's candidates, ranked now: the whole waitlist (an unfiltered call: entries with no provider come only from
 * it), Dentrix's fresh free time for the date and provider, the mirror's facts. An entry whose mobile has an SMS
 * conversation where the assistant is not active now (off, or paused until a time not yet come) is left out before
 * ranking; it is asked at every ranking, so a pause that starts after the fill counts from the next round.
 */
export async function candidatesFor(
  deps: Pick<AppDeps, 'db' | 'log' | 'connectors'>,
  pms: RoleClient<'pms'>,
  fill: Pick<FillRow, 'date' | 'start' | 'end' | 'provider_id' | 'type' | 'patient_id'>,
  signal?: AbortSignal,
): Promise<{ ok: true; found: Found } | { ok: false; code: ConnectorErrorCode }> {
  const { db, log } = deps;
  const [listed, free, providers] = await Promise.all([
    pms.call('list_waitlist', {}, signal),
    // Open online holds taken out (FD-69): a time someone holds is offered to nobody on the waitlist.
    freeWithoutHolds(deps, { from: fill.date, to: fill.date, provider_id: fill.provider_id }, signal),
    pms.call('list_providers', {}, signal),
  ]);
  if (!listed.ok) return { ok: false, code: listed.code };
  if (!free.ok) return { ok: false, code: free.code };
  if (!providers.ok) return { ok: false, code: providers.code };
  const now = clockNow();
  const today = localParts(now, PRACTICE_TIME_ZONE).date;
  const patients = new Map<string, PatientFacts>();
  const entries: WaitlistEntry[] = [];
  for (const e of listed.value.entries) {
    const facts = patients.get(e.patient_id) ?? factsOf(db, e.patient_id, today);
    if (!facts) continue;
    patients.set(e.patient_id, facts);
    if (facts.mobile !== null && assistantInactiveAt(db, facts.mobile, now.toISOString())) continue;
    entries.push(e);
  }
  const ctx: SlotContext = { rules: getSchedulingRules(db, log), profile: getPracticeProfile(db, log), providers: providers.value.providers, now };
  const ranked = rankCandidates(freedOf(fill), entries, { free: free.value.free, ctx, patients });
  const names = Object.fromEntries(providers.value.providers.map((p) => [p.id, p.name]));
  return { ok: true, found: { ranked, patients, names, ctx } };
}

export const providerNameIn = (names: Record<string, string>, id: string): string => (Object.hasOwn(names, id) ? (names[id] ?? '') : '');

// ───────────── rounds ─────────────

/** The round waits: the first sweep at or after `retryAt` resumes it. */
function hold(deps: Pick<AppDeps, 'db' | 'log'>, fillId: number, retryAt: string, reason: string, sofar: Counts): Counts {
  deps.db.prepare("UPDATE waitlist_fills SET retry_at = ?, updated_at = ? WHERE id = ? AND state = 'offering'").run(retryAt, clockNow().toISOString(), fillId);
  deps.log.info({ fill_id: fillId, state: 'held', reason }, 'waitlist fill');
  return sofar;
}

function beginRound(db: Db, fillId: number, round: number): void {
  const at = clockNow().toISOString();
  db.prepare("UPDATE waitlist_fills SET round = ?, retry_at = ?, updated_at = ? WHERE id = ? AND state = 'offering'").run(round, at, at, fillId);
}

const REACHED: readonly OfferState[] = ['sent', 'accepted', 'declined', 'expired', 'taken'];
const HOLDS: ReadonlySet<string> = new Set(['outside_window', 'paused']);

/**
 * Sends the fill's current round, or the rest of it: the next candidates not yet offered in this fill, until
 * `offers_per_round` offers of the round have reached their patients. A blocked or failed offer is replaced by the next
 * candidate. Outreach paused, the send window closed, Dentrix unreachable, or a patient message no turn has answered
 * among the round's first candidates (UNANSWERED_HOLD_MS) holds the round instead. A candidate reached only to replace
 * another, whose conversation holds such a message, is passed over in this round. Ends with the fill closed when no
 * offer of it is open and no candidate is left.
 */
async function sendRound(deps: AppDeps, fillId: number, s: FillSettings, actor: Actor, signal?: AbortSignal): Promise<Counts> {
  const { db, log } = deps;
  const fill = fillById(db, fillId);
  if (!fill || fill.state !== 'offering') return NONE;
  const pms = deps.connectors.forRole('pms');
  if (!pms) return { offered: 0, closed: closeFill(deps, fillId, 'no_pms') };
  const now = clockNow();
  const nowIso = now.toISOString();
  const profile = getPracticeProfile(db, log);
  // The gate's rules 5 and 6, asked first, so a held round leaves no offer and no blocked message behind.
  if (outreachPaused(db)) return hold(deps, fillId, nowIso, 'paused', NONE);
  if (!inSendWindow(now, profile)) return hold(deps, fillId, nextWindowStart(now, profile).toISOString(), 'outside_window', NONE);
  const got = await candidatesFor(deps, pms, fill, signal);
  if (!got.ok) return hold(deps, fillId, nowIso, got.code, NONE);
  const { ranked, patients, names } = got.found;

  const offered = new Set(db.prepare('SELECT entry_id FROM waitlist_offers WHERE fill_id = ?').pluck().all(fillId) as string[]);
  const reached = db
    .prepare(`SELECT COUNT(*) FROM waitlist_offers WHERE fill_id = ? AND round = ? AND state IN (${REACHED.map(() => '?').join(', ')})`)
    .pluck()
    .get(fillId, fill.round, ...REACHED) as number;
  const approved = fill.entries !== null ? new Set(JSON.parse(fill.entries) as string[]) : null;
  const pool = ranked.map((c, i) => ({ c, rank: i + 1 })).filter(({ c }) => !offered.has(c.entry.id) && (approved === null || approved.has(c.entry.id)));
  const quota = s.offers_per_round - reached;
  const mobileOf = (c: Candidate): string => patients.get(c.entry.patient_id)?.mobile as string;
  if (pool.slice(0, Math.max(quota, 0)).some(({ c }) => unansweredAt(db, mobileOf(c), clockNow().getTime()))) {
    return hold(deps, fillId, nowIso, 'unanswered', NONE);
  }

  const out: Counts = { offered: 0, closed: 0 };
  let sent = 0;
  let passed = 0;
  for (const { c, rank } of pool) {
    if (sent >= quota) break;
    if (signal?.aborted) return hold(deps, fillId, clockNow().toISOString(), 'stopped', out);
    const facts = patients.get(c.entry.patient_id) as PatientFacts;
    const mobile = facts.mobile as string;
    if (unansweredAt(db, mobile, clockNow().getTime())) {
      passed += 1;
      continue;
    }
    const thread = conversationFor(deps, { channel: 'sms', address: mobile, patient_id: c.entry.patient_id }, actor).conversation;
    const at = clockNow();
    const expires = Math.min(at.getTime() + s.offer_minutes * MINUTE_MS, slotStartMs(fill) - s.min_lead_minutes * MINUTE_MS);
    // Made only while the fill is still offering and no YES is being booked: a fill closed during the round sends no more.
    const offerId = db
      .transaction((): number | null => {
        const f = fillById(db, fillId);
        if (!f || f.state !== 'offering' || isClaimed(db, fillId)) return null;
        const info = db
          .prepare(
            `INSERT INTO waitlist_offers (fill_id, entry_id, patient_id, conversation_id, round, rank, slot, moves, lang, state, expires_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, ?)`,
          )
          .run(fillId, c.entry.id, c.entry.patient_id, thread.id, fill.round, rank, JSON.stringify({ ...c.slot, type: c.entry.appointment_type }), c.moves, facts.lang, new Date(expires).toISOString(), at.toISOString(), at.toISOString());
        return Number(info.lastInsertRowid);
      })
      .immediate();
    if (offerId === null) return out;
    const label = slotLabel(c.slot, providerNameIn(names, c.slot.provider_id), facts.lang);
    let decision;
    try {
      decision = await sendThroughGate(deps, {
        conversationId: thread.id,
        content: { body: fillText('OFFER', facts.lang, { label }) },
        author: WORKFLOW_ACTOR,
        kind: 'proactive',
        workflow: { key: WORKFLOW_KEY, priority: 'waitlist_offer' },
        client_ref: `offer:${offerId}`,
      });
    } catch (err) {
      // noqa: BLE001 — a send the gate could not decide is a failed offer; the next candidate takes its place.
      setOfferState(db, offerId, 'failed');
      log.warn({ fill_id: fillId, offer_id: offerId, state: 'failed', err_class: classOf(err) }, 'waitlist offer');
      continue;
    }
    if (decision.outcome === 'sent') {
      sent += 1;
      out.offered += 1;
      log.info({ fill_id: fillId, offer_id: offerId, state: 'sent' }, 'waitlist offer');
      continue;
    }
    if (decision.outcome === 'blocked' && HOLDS.has(decision.reason)) {
      // The window closed or outreach paused since the check above: this offer was never made, and the round waits.
      db.prepare('DELETE FROM waitlist_offers WHERE id = ?').run(offerId);
      return hold(deps, fillId, decision.next_window_at ?? clockNow().toISOString(), decision.reason, out);
    }
    const state: OfferState = decision.outcome === 'blocked' ? 'blocked' : 'failed';
    setOfferState(db, offerId, state);
    log.info({ fill_id: fillId, offer_id: offerId, state, reason: decision.outcome === 'blocked' ? decision.reason : decision.error }, 'waitlist offer');
  }

  if (sent === 0 && passed > 0 && openOffers(db, fillId) === 0) return hold(deps, fillId, clockNow().toISOString(), 'unanswered', out);
  db.prepare("UPDATE waitlist_fills SET retry_at = NULL, updated_at = ? WHERE id = ? AND state = 'offering'").run(clockNow().toISOString(), fillId);
  if (openOffers(db, fillId) === 0) {
    const f = fillById(db, fillId) as FillRow;
    out.closed += closeFill(deps, fillId, leadPassed(f, s, clockNow().getTime()) ? 'too_late' : 'no_match');
  }
  return out;
}

/** Round one of a fill just made. */
async function firstRound(deps: AppDeps, fillId: number, s: FillSettings, actor: Actor, signal?: AbortSignal): Promise<Counts> {
  if (!startWork(deps.db, fillId)) return NONE;
  try {
    beginRound(deps.db, fillId, 1);
    return await sendRound(deps, fillId, s, actor, signal);
  } finally {
    endWork(deps.db, fillId);
  }
}

/**
 * One sweep's step for a fill in progress: expire its due offers; then resume a held round when its time has come,
 * wait while an offer is open, close it when the lead time has passed or the last round came to nothing, or send the
 * next round. A fill whose YES is being booked is left alone.
 */
async function advance(deps: AppDeps, fillId: number, s: FillSettings, signal?: AbortSignal): Promise<Counts> {
  const { db } = deps;
  if (!startWork(db, fillId)) return NONE;
  try {
    const now = clockNow();
    const nowIso = now.toISOString();
    const expired = db
      .prepare("UPDATE waitlist_offers SET state = 'expired', updated_at = ? WHERE fill_id = ? AND state = 'sent' AND expires_at <= ?")
      .run(nowIso, fillId, nowIso).changes;
    if (expired > 0) deps.log.info({ fill_id: fillId, state: 'expired', count: expired }, 'waitlist offer');
    const fill = fillById(db, fillId);
    if (!fill || fill.state !== 'offering' || isClaimed(db, fillId)) return NONE;
    const open = openOffers(db, fillId);
    if (open === 0 && leadPassed(fill, s, now.getTime())) return { offered: 0, closed: closeFill(deps, fillId, 'too_late') };
    if (fill.retry_at !== null) {
      if (Date.parse(fill.retry_at) > now.getTime()) return NONE;
      return await sendRound(deps, fillId, s, WORKFLOW_ACTOR, signal);
    }
    if (open > 0) return NONE;
    if (fill.round >= s.max_rounds) return { offered: 0, closed: closeFill(deps, fillId, 'no_match') };
    beginRound(db, fillId, fill.round + 1);
    return await sendRound(deps, fillId, s, WORKFLOW_ACTOR, signal);
  } finally {
    endWork(db, fillId);
  }
}

// ───────────── fills ─────────────

/**
 * The fill for `ref`, made now unless one exists: the same ref answers its fill; for open time, so does an unfinished
 * fill on the same date and provider whose time overlaps. One immediate transaction, so two at once make one.
 */
function createFill(
  db: Db,
  freed: FreedTime,
  o: { ref: string; appointmentId: string | null; entries: readonly string[] | null; noPms: boolean; openTime: boolean },
): { fill: FillRow; created: boolean } {
  return db
    .transaction(() => {
      const same = db.prepare('SELECT * FROM waitlist_fills WHERE ref = ?').get(o.ref) as FillRow | undefined;
      if (same) return { fill: same, created: false };
      if (o.openTime) {
        const overlapping = db
          .prepare("SELECT * FROM waitlist_fills WHERE state = 'offering' AND date = ? AND provider_id = ? AND start < ? AND end > ? ORDER BY id LIMIT 1")
          .get(freed.date, freed.provider_id, freed.end, freed.start) as FillRow | undefined;
        if (overlapping) return { fill: overlapping, created: false };
      }
      const at = clockNow().toISOString();
      const info = db
        .prepare(
          `INSERT INTO waitlist_fills (ref, appointment_id, patient_id, date, start, end, provider_id, type, state, reason, round, entries, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          o.ref,
          o.appointmentId,
          freed.patient_id,
          freed.date,
          freed.start,
          freed.end,
          freed.provider_id,
          freed.type,
          o.noPms ? 'unfilled' : 'offering',
          o.noPms ? 'no_pms' : null,
          o.entries === null ? null : JSON.stringify(o.entries),
          at,
          at,
        );
      return { fill: fillById(db, Number(info.lastInsertRowid)) as FillRow, created: true };
    })
    .immediate();
}

interface Cancelled {
  id: string;
  patient_id: string;
  provider_id: string;
  date: string;
  start: string;
  end: string;
  type: string;
  pms_updated_at: string;
}

/** Mirrored visits cancelled after fills began, with no fill yet, starting at least the lead time ahead. */
function newCancellations(db: Db, since: string, s: FillSettings, nowMs: number): Cancelled[] {
  const today = localParts(new Date(nowMs), PRACTICE_TIME_ZONE).date;
  const rows = db
    .prepare(
      `SELECT a.id, a.patient_id, a.provider_id, a.date, a.start, a.end, a.type, a.pms_updated_at FROM crm_appointments a
        WHERE a.status = 'cancelled' AND a.date >= ? AND NOT EXISTS (SELECT 1 FROM waitlist_fills f WHERE f.ref = 'appt:' || a.id)
        ORDER BY a.date, a.start, a.id`,
    )
    .all(today) as Cancelled[];
  const after = Date.parse(since);
  return rows.filter(
    (v) => Date.parse(v.pms_updated_at) > after && AppointmentType.safeParse(v.type).success && slotStartMs(v) - nowMs >= s.min_lead_minutes * MINUTE_MS,
  );
}

/**
 * Takes the booked patient's entry off the Dentrix waitlist (an entry already gone counts). The key is the accepted
 * offer's, so a retry writes once. True when the fill's entry is now removed.
 */
export async function removeEntry(deps: Pick<AppDeps, 'db' | 'log' | 'connectors'>, fillId: number, signal?: AbortSignal): Promise<boolean> {
  const { db } = deps;
  const offer = db
    .prepare(
      `SELECT o.id, o.entry_id FROM waitlist_offers o JOIN waitlist_fills f ON f.id = o.fill_id
        WHERE f.id = ? AND f.state = 'filled' AND f.entry_removed = 0 AND o.state = 'accepted'`,
    )
    .get(fillId) as { id: number; entry_id: string } | undefined;
  if (!offer) return false;
  const pms = deps.connectors.forRole('pms');
  if (!pms) return false;
  const removed = await pms.call('remove_from_waitlist', { entry_id: offer.entry_id, idempotency_key: `waitlist_remove:${offer.id}` }, signal);
  if (!removed.ok && removed.code !== 'not_found') {
    deps.log.warn({ fill_id: fillId, offer_id: offer.id, state: 'entry_kept', err: removed.code }, 'waitlist fill');
    return false;
  }
  db.prepare('UPDATE waitlist_fills SET entry_removed = 1, updated_at = ? WHERE id = ?').run(clockNow().toISOString(), fillId);
  deps.log.info({ fill_id: fillId, offer_id: offer.id, state: 'entry_removed' }, 'waitlist fill');
  return true;
}

/**
 * One sweep: start a fill for each new cancellation (only while the cancellation_fill scenario is enabled with policy
 * auto), then advance the fills already in progress, then retry taking booked patients off the waitlist. It marks when
 * fills began if startFillSweep has not. Never starts an open-time fill.
 */
export async function runFillSweep(deps: AppDeps, signal?: AbortSignal): Promise<{ started: number; offered: number; closed: number }> {
  const { db } = deps;
  const s = getFillSettings(db);
  const out = { started: 0, offered: 0, closed: 0 };
  const add = (c: Counts) => {
    out.offered += c.offered;
    out.closed += c.closed;
  };
  const now = clockNow();
  const since = fillsSince(db, now.toISOString());
  // Read before new fills start: a fill started here waits for the next sweep, as a held round does.
  const inProgress = db.prepare("SELECT id FROM waitlist_fills WHERE state = 'offering' ORDER BY id").pluck().all() as number[];

  if (scenarioAuto(db)) {
    for (const v of newCancellations(db, since, s, now.getTime())) {
      if (signal?.aborted) break;
      const freed: FreedTime = { date: v.date, start: v.start, end: v.end, provider_id: v.provider_id, type: v.type as AppointmentType, patient_id: v.patient_id };
      const noPms = deps.connectors.forRole('pms') === null;
      const made = createFill(db, freed, { ref: `appt:${v.id}`, appointmentId: v.id, entries: null, noPms, openTime: false });
      if (!made.created) continue;
      out.started += 1;
      deps.log.info({ fill_id: made.fill.id, state: made.fill.state, reason: made.fill.reason }, 'waitlist fill');
      if (noPms) out.closed += 1;
      else add(await firstRound(deps, made.fill.id, s, WORKFLOW_ACTOR, signal));
    }
  }
  for (const id of inProgress) {
    if (signal?.aborted) break;
    add(await advance(deps, id, s, signal));
  }
  const booked = db.prepare("SELECT id FROM waitlist_fills WHERE state = 'filled' AND entry_removed = 0 ORDER BY id").pluck().all() as number[];
  for (const id of booked) {
    if (signal?.aborted) break;
    await removeEntry(deps, id, signal);
  }
  return out;
}

/**
 * Gives back every claim a crash left. A booking runs inside one turn, and the responder releases its claim on any
 * throw or abort, so an `accepted` offer on a fill that is still `offering`, with no turn in flight, can only be left
 * by a process that died. The fill's state is the test: a booked winner stays `accepted` for good on its `filled` fill
 * (the sweep's entry removal reads it, and its later yes must not be told TAKEN), so only a claim on an `offering`
 * fill is a leftover. The offer is open again (`sent`) before its `expires_at`, else `expired`. Run once, when the
 * sweep job starts, and never from a tick, where a booking may be in flight; no age decides it, since demo time jumps
 * would release live claims.
 */
function releaseCrashedClaims(deps: AppDeps): void {
  const { db, log } = deps;
  const nowMs = clockNow().getTime();
  const at = new Date(nowMs).toISOString();
  const held = db.prepare("SELECT id, fill_id, expires_at FROM waitlist_offers WHERE state = 'accepted' AND fill_id IN (SELECT id FROM waitlist_fills WHERE state = 'offering') ORDER BY id").all() as Pick<OfferRow, 'id' | 'fill_id' | 'expires_at'>[];
  for (const o of held) {
    const state = o.expires_at !== null && Date.parse(o.expires_at) <= nowMs ? 'expired' : 'sent';
    const changed = db.prepare("UPDATE waitlist_offers SET state = ?, updated_at = ? WHERE id = ? AND state = 'accepted'").run(state, at, o.id).changes;
    if (changed > 0) log.info({ offer_id: o.id, fill_id: o.fill_id, state }, 'waitlist claim released');
  }
}

/** The sweep every `intervalMs` (services.ts starts it with the other background jobs). Never keeps the process alive. */
export function startFillSweep(deps: AppDeps, opts: { intervalMs?: number } = {}): { stop(): Promise<void> } {
  // Two steps, each in its own try: a failure of one must not stop the other, nor the job starting.
  try {
    // Fills begin when the job starts, not at its first interval: a visit cancelled in between is still offered. The
    // sweep's own call is then a no-op.
    fillsSince(deps.db, clockNow().toISOString());
  } catch (err) {
    // noqa: BLE001 — a failure here must not stop the job starting; the mark is set by the first sweep. Class only.
    deps.log.error({ err_class: classOf(err) }, 'waitlist sweep start failed');
  }
  try {
    releaseCrashedClaims(deps);
  } catch (err) {
    // noqa: BLE001 — a failure here must not stop the job starting; a held claim stays until the next start. Class only.
    deps.log.error({ err_class: classOf(err) }, 'waitlist claim release failed');
  }
  const abort = new AbortController();
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (running) return;
    running = runFillSweep(deps, abort.signal)
      .then(() => undefined)
      .catch((err: unknown) => deps.log.error({ err_class: classOf(err) }, 'waitlist fill sweep failed'))
      .finally(() => {
        running = null;
      });
  }, opts.intervalMs ?? SWEEP_INTERVAL_MS);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      abort.abort();
      // A round in flight finishes (its calls see the abort) before the database closes.
      await running;
    },
  };
}

function viewOf(db: Db, f: FillRow): FillView {
  const offers = db.prepare('SELECT patient_id, rank, state FROM waitlist_offers WHERE fill_id = ? ORDER BY round, rank, id').all(f.id) as FillView['offers'];
  return {
    id: f.id,
    ref: f.ref,
    appointment_id: f.appointment_id,
    date: f.date,
    start: f.start,
    end: f.end,
    provider_id: f.provider_id,
    type: f.type,
    state: f.state,
    reason: f.reason,
    offers,
  };
}

/** The fills still offering a time on the date, earliest first (FD-35's Today tile). */
export function listOpenFills(db: Db, date: LocalDate): FillView[] {
  const rows = db.prepare("SELECT * FROM waitlist_fills WHERE date = ? AND state = 'offering' ORDER BY start, id").all(date) as FillRow[];
  return rows.map((f) => viewOf(db, f));
}

/**
 * FD-60: open time after a person's OK, with the same rounds, offers, expiry and YES booking as a cancellation's fill.
 * `entries` (in rank order) limit every round to them, each re-ranked now and skipped if no longer a candidate, so a
 * later round holds only approved entries not yet offered. An existing `ref` answers its fill and sends nothing; for
 * open time, so does an unfinished fill on the same date and provider whose time overlaps, checked in the insert's
 * immediate transaction.
 */
export async function startFill(deps: AppDeps, freed: FreedTime, o: { ref: string; entries?: readonly string[]; actor: Actor }): Promise<FillView> {
  const { db } = deps;
  const appointmentId = o.ref.startsWith('appt:') ? o.ref.slice('appt:'.length) : null;
  const noPms = deps.connectors.forRole('pms') === null;
  const made = createFill(db, freed, { ref: o.ref, appointmentId, entries: o.entries ?? null, noPms, openTime: appointmentId === null });
  if (made.created) {
    deps.log.info({ fill_id: made.fill.id, state: made.fill.state, reason: made.fill.reason }, 'waitlist fill');
    if (!noPms) await firstRound(deps, made.fill.id, getFillSettings(db), o.actor);
  }
  return viewOf(db, fillById(db, made.fill.id) as FillRow);
}
