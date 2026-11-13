// Identity tiers (spec §11 "Identity"): who the assistant may act for. A conversation is verified only on a text
// phone channel (SMS, WhatsApp) whose number is on file for exactly one patient in FD-18's mirror; on a call (voice,
// §11.1) caller ID only links, and the caller's last name and date of birth verify for that call alone; a household's
// shared number stays unverified until verify_identity picks one member by name and date of birth; email, web chat,
// social and forms are never verified here. Tiers change only through FD-14's updateConversation, as the assistant,
// and a link staff made is never undone. Nothing here logs; events carry field names and results, never values.

import { PRACTICE_TIME_ZONE, type Channel, type ChannelClass, type ConversationRow, type CrmPatientRow, type IdentityTier } from '../contracts.js';
import { addEvent, getConversation, updateConversation } from '../conversations/core.js';
import { ConversationError, type Actor } from '../conversations/types.js';
import { fold } from '../crm/queries.js';
import { findCrmPatientsByAddress, getCrmPatient } from '../crm/read.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { LocalDate } from '../integrations/contracts/pms.js';
import { now } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';
import { localParts } from '../lib/time.js';

const ASSISTANT: Actor = { kind: 'assistant' };
const SYSTEM: Actor = { kind: 'system' };
const PHONE_CHANNELS: ReadonlySet<Channel> = new Set(['sms', 'whatsapp', 'voice']);
/** Wrong answers in one practice day before verification locks for the rest of it. */
export const LOCK_AFTER = 3;
/** How long a last name and date of birth confirmation stands for a records request. */
export const RECORDS_CONFIRM_MS = 30 * 60_000;
/** How long a household pick stands without a message from the patient: a longer silence is a new call. */
export const HOUSEHOLD_IDLE_MS = 30 * 60_000;

/** phone: the sender's number is known (WhatsApp counts by name: its channel class is fixed here, not by FD-22). */
export function channelClass(channel: Channel | null): ChannelClass {
  return channel !== null && PHONE_CHANNELS.has(channel) ? 'phone' : 'other';
}

// ───────────── who may call an action ─────────────

export interface AllowContext {
  tier: IdentityTier;
  channel: ChannelClass;
  kind: 'patient' | 'operations';
}

/** The `allowed` rules of the catalog's table. Operations items get no actions. */
export const ALLOW = {
  any: (c: AllowContext): boolean => c.kind === 'patient',
  verified: (c: AllowContext): boolean => c.kind === 'patient' && c.tier === 'verified',
  phoneUnknown: (c: AllowContext): boolean => c.kind === 'patient' && c.channel === 'phone' && c.tier === 'unknown',
  phoneKnown: (c: AllowContext): boolean => c.kind === 'patient' && c.channel === 'phone' && (c.tier === 'unverified' || c.tier === 'verified'),
  other: (c: AllowContext): boolean => c.kind === 'patient' && c.channel === 'other',
} as const;

// ───────────── identify ─────────────

/**
 * The event that made the conversation's current link: the oldest of the newest `identified` events naming its
 * patient. A later change of tier alone (identify, a household pick) keeps the one who linked (FD-30).
 */
function linkOf(db: Db, c: Pick<ConversationRow, 'id' | 'patient_id'>): { by: string; eventId: number } | null {
  if (c.patient_id === null) return null;
  const rows = db
    .prepare(
      "SELECT id, actor_kind, json_extract(detail, '$.patient_id') AS patient_id FROM conversation_events WHERE conversation_id = ? AND type = 'identified' ORDER BY id DESC",
    )
    .all(c.id) as { id: number; actor_kind: string; patient_id: string | null }[];
  let link: { by: string; eventId: number } | null = null;
  for (const r of rows) {
    if (r.patient_id !== c.patient_id) break;
    link = { by: r.actor_kind, eventId: r.id };
  }
  return link;
}

/** Who made the conversation's current link. */
const lastLinker = (db: Db, c: Pick<ConversationRow, 'id' | 'patient_id'>): string | undefined => linkOf(db, c)?.by;

function staffLinked(db: Db, c: ConversationRow): boolean {
  const by = lastLinker(db, c);
  return by === 'staff' || by === 'break_glass';
}

type Tier = { patient_id: string | null; identity: IdentityTier };

export const practiceDay = (at: Date): LocalDate => localParts(at, PRACTICE_TIME_ZONE).date;

/**
 * Whether the household member verify_identity last picked on this thread still stands: from that pick through each
 * message the patient sent since to now, no silence longer than HOUSEHOLD_IDLE_MS, all on the pick's practice day.
 * Measured from the pick, never from the newest message alone: identify runs just after a message arrives.
 */
function pickStands(db: Db, conversationId: number, at: Date): boolean {
  const picked = db
    .prepare("SELECT at FROM conversation_events WHERE conversation_id = ? AND type = 'identity_check' AND json_extract(detail, '$.result') = 'match' ORDER BY id DESC LIMIT 1")
    .pluck()
    .get(conversationId) as string | undefined;
  if (picked === undefined) return false;
  const pickedMs = Date.parse(picked);
  if (practiceDay(new Date(pickedMs)) !== practiceDay(at)) return false;
  const inbound = db.prepare("SELECT created_at FROM conversation_messages WHERE conversation_id = ? AND direction = 'in' ORDER BY id").pluck().all(conversationId) as string[];
  let last = pickedMs;
  for (const t of [...inbound.map((x) => Date.parse(x)).filter((t) => t >= pickedMs), at.getTime()]) {
    if (t - last > HOUSEHOLD_IDLE_MS) return false;
    last = Math.max(last, t);
  }
  return true;
}

function tierOf(db: Db, c: ConversationRow & { channel: Channel; address: string }): Tier {
  if (channelClass(c.channel) === 'other') {
    // Never linked or verified here. A patient a workflow or the system opened the thread for stays named, unverified.
    const keep = c.patient_id !== null && lastLinker(db, c) !== 'assistant' ? c.patient_id : null;
    return { patient_id: keep, identity: 'unverified' };
  }
  const matches = findCrmPatientsByAddress(db, c.channel as 'sms' | 'whatsapp' | 'voice', c.address);
  if (c.channel === 'voice' && matches.length === 1) {
    // Caller ID can be spoofed (§11.1): it links, and only verify_identity verifies. A verified tier on a voice thread
    // was set during this call (endCallVerification ends it at each call's start and end), so it stands while the
    // linked patient still holds the number.
    const only = matches[0]!;
    return { patient_id: only.id, identity: c.identity === 'verified' && c.patient_id === only.id ? 'verified' : 'unverified' };
  }
  if (matches.length === 1) return { patient_id: matches[0]!.id, identity: 'verified' };
  if (matches.length > 1) {
    // The member verify_identity picked stays picked through one call: while the number is still theirs and the patient
    // keeps writing (pickStands). After that, whoever holds the shared phone answers the first name and date of birth again.
    const picked = c.identity === 'verified' && c.patient_id !== null && matches.some((m) => m.id === c.patient_id);
    if (picked && pickStands(db, c.id, now())) return { patient_id: c.patient_id, identity: 'verified' };
    return { patient_id: null, identity: 'unverified' };
  }
  // On file for nobody. A record register_new_patient just created on this thread may not be mirrored yet: its link
  // stays until the mirror has the record (then the number decides as above).
  if (c.identity === 'verified' && c.patient_id !== null && lastLinker(db, c) === 'assistant' && getCrmPatient(db, c.patient_id) === null) {
    return { patient_id: c.patient_id, identity: 'verified' };
  }
  return { patient_id: null, identity: 'unknown' };
}

/**
 * A staff link's tier (FD-30's access amendment), read from the mirror at each message on SMS and WhatsApp, the
 * channels FD-100's staffLinkTier verifies by number: verified on a number that holds only the linked patient; on a
 * number several patients share, verified only while the linked patient's own first name and date of birth, given
 * since the link, stand as a household pick does (D1); on a number that no longer holds the linked patient,
 * unverified. The link is kept either way. On voice (§11.1 also asks last name and date of birth there) and every other
 * channel, it stays as staff set it.
 */
function staffTier(db: Db, c: ConversationRow & { channel: Channel; address: string }): IdentityTier {
  if (c.channel !== 'sms' && c.channel !== 'whatsapp') return c.identity;
  const members = findCrmPatientsByAddress(db, c.channel, c.address);
  if (!members.some((m) => m.id === c.patient_id)) return 'unverified';
  if (members.length === 1) return 'verified';
  const link = linkOf(db, c);
  const lastMatch = db
    .prepare("SELECT max(id) FROM conversation_events WHERE conversation_id = ? AND type = 'identity_check' AND json_extract(detail, '$.result') = 'match'")
    .pluck()
    .get(c.id) as number | null;
  return link !== null && lastMatch !== null && lastMatch > link.eventId && pickStands(db, c.id, now()) ? 'verified' : 'unverified';
}

/** The conversation with its tier brought up to date from the mirror (FD-30 calls it at the start of every turn). */
export function identify(deps: Pick<AppDeps, 'db'>, conversationId: number): ConversationRow {
  const { db } = deps;
  return db
    .transaction(() => {
      const c = getConversation(db, conversationId);
      if (!c) throw new ConversationError('not_found');
      if (c.kind !== 'patient' || c.channel === null || c.address === null) return c;
      if (staffLinked(db, c)) {
        const tier = staffTier(db, { ...c, channel: c.channel, address: c.address });
        return tier === c.identity ? c : updateConversation(db, c.id, { identity: tier }, ASSISTANT);
      }
      const want = tierOf(db, { ...c, channel: c.channel, address: c.address });
      if (want.patient_id === c.patient_id && want.identity === c.identity) return c;
      return updateConversation(db, c.id, want, ASSISTANT);
    })
    .immediate();
}

/**
 * identify for a dry run (FD-30 rule 11): the tier the mirror gives the subject's row, with nothing saved. A link
 * already on the subject is kept.
 */
export function identifyDry(deps: Pick<AppDeps, 'db'>, c: ConversationRow): ConversationRow {
  if (c.kind !== 'patient' || c.channel === null || c.address === null || c.patient_id !== null) return c;
  return { ...c, ...tierOf(deps.db, { ...c, channel: c.channel, address: c.address }) };
}

// ───────────── verify_identity ─────────────

const same = (a: string, b: string): boolean => fold(a.trim()) === fold(b.trim());

function matchesClaim(p: CrmPatientRow, claim: { first_name?: string; last_name?: string; date_of_birth: LocalDate }): boolean {
  if (p.date_of_birth !== claim.date_of_birth) return false;
  if (claim.first_name !== undefined && !same(p.first_name, claim.first_name)) return false;
  if (claim.last_name !== undefined && !same(p.last_name, claim.last_name)) return false;
  return true;
}

interface CheckRow {
  id: number;
  at: string;
  type: string;
  detail: string;
}

function checksOf(db: Db, conversationId: number): CheckRow[] {
  return db
    .prepare("SELECT id, at, type, detail FROM conversation_events WHERE conversation_id = ? AND type IN ('identity_check', 'identified') ORDER BY id")
    .all(conversationId) as CheckRow[];
}

function detailOf(row: Pick<CheckRow, 'detail'>): { result?: unknown; fields?: unknown } {
  try {
    return JSON.parse(row.detail) as { result?: unknown; fields?: unknown };
  } catch {
    return {};
  }
}

const phoneKey = (address: string): string => normalisePhone(address) ?? address;

/**
 * Every patient thread on SMS, WhatsApp or voice for this number: the channel is the sender's choice, not another
 * person. Numbers compare normalised, here rather than in SQL; the query only narrows by the last seven digits.
 */
export function phoneThreadIds(db: Db, address: string): number[] {
  const key = phoneKey(address);
  return (
    db
      .prepare("SELECT id, address FROM conversations WHERE kind = 'patient' AND channel IN ('sms', 'whatsapp', 'voice') AND substr(address, -7) = ?")
      .all(key.slice(-7)) as { id: number; address: string }[]
  )
    .filter((r) => phoneKey(r.address) === key)
    .map((r) => r.id);
}

/** The events of one type on these threads stamped on the practice day. */
export function eventsOnDay(db: Db, conversationIds: readonly number[], type: string, day: LocalDate): { at: string; detail: string }[] {
  if (conversationIds.length === 0) return [];
  const rows = db
    .prepare(`SELECT at, detail FROM conversation_events WHERE type = ? AND conversation_id IN (${conversationIds.map(() => '?').join(', ')}) ORDER BY id`)
    .all(type, ...conversationIds) as { at: string; detail: string }[];
  return rows.filter((r) => practiceDay(new Date(r.at)) === day);
}

/** Wrong answers this practice day on any phone channel of the number. */
function failuresOn(db: Db, address: string, day: LocalDate): number {
  return eventsOnDay(db, phoneThreadIds(db, address), 'identity_check', day).filter((r) => detailOf(r).result === 'no_match').length;
}

const CLAIM_FIELDS = ['first_name', 'last_name', 'date_of_birth'] as const;

/**
 * Checks a claim of name and date of birth against the patients the conversation may be: everyone on file for the
 * number when nobody is linked or the number is a household's (unless staff linked it), else the linked patient. Exactly one match links that patient as verified. Each check writes one
 * `identity_check` event (field names only). The third failure in a practice day on the number, over SMS, WhatsApp and
 * voice together, and every check after it that day, answers `locked`; a failure never says which field was wrong. Runs in one write transaction, so two checks at once
 * on any connection count their failures one after the other. Dry-run reads and answers, and writes nothing.
 */
export function verifyIdentity(
  deps: Pick<AppDeps, 'db'>,
  conversationId: number,
  claim: { first_name?: string; last_name?: string; date_of_birth: LocalDate },
  /** conversation: the row a dry run holds (FD-30 rule 11), read in place of the stored one only when dryRun is set */
  opts: { dryRun?: boolean; conversation?: ConversationRow } = {},
): { ok: true; patient_id: string } | { ok: false; error: 'no_match' | 'locked' | 'not_allowed' } {
  const { db } = deps;
  return db
    .transaction((): { ok: true; patient_id: string } | { ok: false; error: 'no_match' | 'locked' | 'not_allowed' } => {
      const c = opts.dryRun === true && opts.conversation !== undefined ? opts.conversation : getConversation(db, conversationId);
      if (!c || c.kind !== 'patient' || c.address === null || channelClass(c.channel) !== 'phone' || c.identity === 'unknown') {
        return { ok: false, error: 'not_allowed' };
      }
      const members = findCrmPatientsByAddress(db, c.channel as 'sms' | 'whatsapp' | 'voice', c.address);
      // FD-30's access amendment: a number that does not hold the patient staff linked can never verify that link.
      if (staffLinked(db, c) && !members.some((m) => m.id === c.patient_id)) return { ok: false, error: 'not_allowed' };
      const day = practiceDay(now());
      const failures = failuresOn(db, c.address, day);
      if (failures >= LOCK_AFTER) return { ok: false, error: 'locked' };

      // On a shared number whoever holds the phone may be any member, linked or not, so every member is a candidate. A
      // number with one patient, and a link staff made, check only the linked patient.
      const household = members.length > 1 && !staffLinked(db, c);
      const linked = c.patient_id !== null ? getCrmPatient(db, c.patient_id) : null;
      const candidates = c.patient_id === null || household ? members : linked ? [linked] : [];
      // On a call (§11.1) the last name is always asked, and on a shared number the first name with it; a claim
      // short of that is a wrong answer.
      const named =
        c.channel === 'voice'
          ? claim.last_name !== undefined && (candidates.length <= 1 || claim.first_name !== undefined)
          : claim.first_name !== undefined || claim.last_name !== undefined;
      const hits = named ? candidates.filter((p) => matchesClaim(p, claim)) : [];
      const hit = hits.length === 1 ? hits[0]! : null;

      if (!opts.dryRun) {
        // The link first: recordsConfirmed reads a change of link after a check as the end of its confirmation.
        if (hit && (c.patient_id !== hit.id || c.identity !== 'verified')) updateConversation(db, c.id, { patient_id: hit.id, identity: 'verified' }, ASSISTANT);
        const fields = CLAIM_FIELDS.filter((f) => claim[f] !== undefined).join(',');
        addEvent(db, c.id, 'identity_check', { result: hit ? 'match' : 'no_match', fields }, ASSISTANT);
      }
      if (hit) return { ok: true, patient_id: hit.id };
      return failures + 1 >= LOCK_AFTER ? { ok: false, error: 'locked' } : { ok: false, error: 'no_match' };
    })
    .immediate();
}

/**
 * Whether the linked patient's last name and date of birth were confirmed in the last 30 minutes (practice clock, as
 * the events are stamped): a matching check naming both, with no change of link since.
 */
export function recordsConfirmed(db: Db, conversationId: number, at: Date): boolean {
  const rows = checksOf(db, conversationId);
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.type === 'identified') return false;
    const d = detailOf(row);
    const fields = typeof d.fields === 'string' ? d.fields.split(',') : [];
    if (d.result === 'match' && fields.includes('last_name') && fields.includes('date_of_birth')) {
      const age = at.getTime() - Date.parse(row.at);
      return age >= 0 && age <= RECORDS_CONFIRM_MS;
    }
  }
  return false;
}

/**
 * The end of a call's verification (F1): run when a call starts and when it ends, so a verification lasts one call.
 * A verified thread drops to unverified, and a household pick's link is dropped; a link staff made, or the one
 * caller ID made, stays. Written as the system.
 */
export function endCallVerification(deps: Pick<AppDeps, 'db'>, conversationId: number): ConversationRow {
  const { db } = deps;
  return db
    .transaction(() => {
      const c = getConversation(db, conversationId);
      if (!c) throw new ConversationError('not_found');
      if (c.kind !== 'patient' || c.channel === null || c.address === null) return c;
      const shared = channelClass(c.channel) === 'phone' && findCrmPatientsByAddress(db, c.channel as 'sms' | 'whatsapp' | 'voice', c.address).length > 1;
      if (c.patient_id !== null && shared && !staffLinked(db, c)) return updateConversation(db, c.id, { patient_id: null, identity: 'unverified' }, SYSTEM);
      if (c.identity === 'verified') return updateConversation(db, c.id, { identity: 'unverified' }, SYSTEM);
      return c;
    })
    .immediate();
}
