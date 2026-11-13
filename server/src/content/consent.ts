// Photo consent (FD-75, spec §6.9 Content): a patient is featured only with a signed photo and marketing consent on file
// in Dentrix. The daily 05:30 check and Check again move a waiting item into review once it is; Request consent asks
// the patient with a fixed text through FD-16's gate, at most once in 30 days. No photo, link or treatment is ever sent.
// Logs carry item ids, statuses and codes: never a name, a number, an address or the text.

import { PRACTICE_TIME_ZONE, type BlockReason, type ContentItem } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import type { Actor } from '../exceptions/types.js';
import { conversationFor, sendThroughGate } from '../gate/gate.js';
import { now as clockNow, nowIso, realNowMs } from '../lib/clock.js';
import { localParts } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { claimDaily } from '../workflows/daily.js';
import { audit, consentOnFile, ContentError, getRowOrThrow, rowHits, toItem, type ContentRow } from './core.js';
import { consentGone, toReview } from './store.js';

export { consentOnFile } from './core.js';

const SYSTEM: Actor = { kind: 'system' };
const BATCH = 50;
const DAY_MS = 86_400_000;
const REQUEST_EVERY_DAYS = 30;
const CHECK_AGAIN_MS = 60_000;
export const CONSENT_CHECK_EVERY_MS = 60_000;
const CONSENT_CHECK_AT = '05:30';
const CONSENT_CHECK_KEY = 'content:consents';

/** A consent-only write: the state and when it was read. The content's version is not raised: no text changed. */
function recordConsent(db: Db, row: ContentRow, state: 'on_file' | 'needed' | 'requested'): void {
  db.prepare('UPDATE content_items SET consent_state = ?, consent_checked_at = ? WHERE id = ?').run(state, nowIso(), row.id);
}

/**
 * Reads the featured patient's consent once and acts on it. In needs consent: on file (and no hits) goes to review with
 * an approval item. Approved or scheduled: a consent gone sends it back. Otherwise the state is recorded. A round
 * aborted during the read writes nothing.
 */
async function recheck(deps: AppDeps, row: ContentRow, actor: Actor, signal: AbortSignal): Promise<ContentRow> {
  const { db } = deps;
  if (row.featured_patient_id === null) {
    // Nobody featured: nothing to wait for.
    if (row.status === 'needs_consent' && rowHits(db, row).length === 0) return toReview(deps, row, 'needs_consent', { consent_state: null }, actor);
    return row;
  }
  const result = await consentOnFile(deps, row.featured_patient_id, signal);
  if (signal.aborted) return row;
  audit(db, actor, 'content.consent_check', row.id, { item: row.id, patient: row.featured_patient_id, result });
  if (result === 'on_file' && row.status === 'needs_consent' && rowHits(db, row).length === 0) {
    return toReview(deps, row, 'needs_consent', { consent_state: 'on_file', consent_checked_at: nowIso() }, actor);
  }
  if (result === 'needed' && (row.status === 'approved' || row.status === 'scheduled')) {
    deps.log.info({ item: row.id, status: row.status }, 'content consent gone');
    return consentGone(db, row, actor);
  }
  // Unknown (no pms connector, or no answer) counts as not on file, and changes nothing but when it was read.
  const state = result === 'on_file' ? 'on_file' : row.consent_state === 'requested' ? 'requested' : 'needed';
  recordConsent(db, row, state);
  return getRowOrThrow(db, row.id);
}

/**
 * The daily check: at most 50 items waiting in needs consent, never-checked first, then the oldest check. Returns how
 * many it read. An abort stops it between items.
 */
export async function checkPendingConsents(deps: AppDeps, signal: AbortSignal): Promise<number> {
  const rows = deps.db
    .prepare(
      `SELECT * FROM content_items WHERE status = 'needs_consent'
       ORDER BY consent_checked_at IS NOT NULL, consent_checked_at, id LIMIT ?`,
    )
    .all(BATCH) as ContentRow[];
  let checked = 0;
  for (const row of rows) {
    if (signal.aborted) break;
    try {
      await recheck(deps, row, SYSTEM, signal);
      if (!signal.aborted) checked += 1;
    } catch (err) {
      // An item edited or moved mid-round is the next round's.
      if (!(err instanceof ContentError)) throw err;
      deps.log.warn({ item: row.id, code: err.code }, 'content consent check skipped an item');
    }
  }
  if (checked > 0) deps.log.info({ checked }, 'content consents checked');
  return checked;
}

/**
 * The 05:30 job (started and stopped by main.ts): a timer every `everyMs` (unref'd) claims the practice day's slot and
 * runs one round. `stop()` clears the timer, aborts a running round and waits for it, so the database outlives it.
 */
export function startConsentCheck(deps: AppDeps, everyMs = CONSENT_CHECK_EVERY_MS): { stop(): Promise<void> } {
  const ctrl = new AbortController();
  let current: Promise<void> | null = null;
  const tick = (): void => {
    if (current || ctrl.signal.aborted) return;
    try {
      if (!claimDaily(deps.db, CONSENT_CHECK_KEY, CONSENT_CHECK_AT, clockNow(), getPracticeProfile(deps.db, deps.log))) return;
    } catch (err) {
      deps.log.warn({ err_class: err instanceof Error ? err.name : 'unknown' }, 'content consent claim failed');
      return;
    }
    current = checkPendingConsents(deps, ctrl.signal)
      .then(() => undefined)
      .catch((err: unknown) => deps.log.warn({ err_class: err instanceof Error ? err.name : 'unknown' }, 'content consent round failed'))
      .finally(() => {
        current = null;
      });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      ctrl.abort();
      await current;
    },
  };
}

// ───────────── Check again ─────────────

/** Per database, item id → real ms of its last Check again. A restart forgets, which is accepted. */
const checkedAgainIn = new WeakMap<Db, Map<number, number>>();

/** Check again: once a minute per item, real time (429 rate_limited); the item must feature a patient. */
export async function checkConsentNow(deps: AppDeps, id: number, actor: Actor, signal: AbortSignal): Promise<ContentItem> {
  const row = getRowOrThrow(deps.db, id);
  if (row.featured_patient_id === null) throw new ContentError('no_featured_patient', 409);
  let checkedAgain = checkedAgainIn.get(deps.db);
  if (!checkedAgain) checkedAgainIn.set(deps.db, (checkedAgain = new Map()));
  const at = realNowMs();
  const last = checkedAgain.get(id);
  if (last !== undefined && at - last < CHECK_AGAIN_MS) throw new ContentError('rate_limited', 429);
  checkedAgain.set(id, at);
  for (const [k, v] of checkedAgain) if (at - v >= CHECK_AGAIN_MS) checkedAgain.delete(k);
  return toItem(deps.db, await recheck(deps, row, actor, signal));
}

// ───────────── Request consent ─────────────

const SUBJECT = { en: 'Sharing your smile', es: 'Compartir su sonrisa' } as const;

/** The fixed request, word for word (FD-75's contract): no treatment, no photo, no link. */
export function consentRequestText(lang: 'en' | 'es', firstName: string, practiceName: string): string {
  return lang === 'es'
    ? `Hola ${firstName}, le escribe ${practiceName}. Nos encantaría compartir su sonrisa en nuestras redes sociales, pero solo con su permiso por escrito. Si está de acuerdo, tendremos un breve formulario de consentimiento de fotos para que lo firme en su próxima visita, o responda aquí con cualquier pregunta. Decir que no está completamente bien. Responda STOP para no recibir más mensajes.`
    : `Hi ${firstName}, this is ${practiceName}. We'd love to share your smile on our social media, but only with your written permission. If you're happy to, we'll have a short photo consent form for you to sign at your next visit — or reply here with any questions. Saying no is completely fine. Reply STOP to opt out.`;
}

interface MirrorPatient {
  first_name: string;
  phone: string | null;
  email: string | null;
  preferred_channel: string;
  preferred_language: string;
}

/** The patient's preferred channel, SMS or email, from FD-18's mirror; SMS when they prefer anything else. */
function contactOf(p: MirrorPatient): { channel: 'sms' | 'email'; address: string } | null {
  if (p.preferred_channel === 'email' && p.email) return { channel: 'email', address: p.email };
  if (p.phone) return { channel: 'sms', address: p.phone };
  if (p.email) return { channel: 'email', address: p.email };
  return null;
}

/**
 * Request consent: the fixed text through FD-16's gate to the patient's preferred SMS or email thread, as the staff
 * member, kind proactive, `client_ref` consent:<item>:<practice day> (a repeat that day returns the gate's first
 * decision and sends nothing). Once per patient per 30 days across all items (409 consent_recently_requested), counting
 * the sends the gate sent or has reserved. `sent` marks consent requested; `blocked` returns the gate's reason; a
 * provider failure is 502 send_failed. Every outcome is audited.
 */
export async function requestConsent(
  deps: AppDeps,
  id: number,
  actor: Actor,
  _signal: AbortSignal,
): Promise<{ item: ContentItem; outcome: 'sent' | 'blocked'; reason: BlockReason | null }> {
  const { db } = deps;
  const row = getRowOrThrow(db, id);
  if (row.status === 'published') throw new ContentError('bad_status', 409);
  const patientId = row.featured_patient_id;
  if (patientId === null) throw new ContentError('no_featured_patient', 409);
  if (row.consent_state === 'on_file') throw new ContentError('consent_on_file', 409);
  const p = db.prepare('SELECT first_name, phone, email, preferred_channel, preferred_language FROM crm_patients WHERE id = ?').get(patientId) as MirrorPatient | undefined;
  const to = p ? contactOf(p) : null;
  if (!p || !to) throw new ContentError('no_contact', 409);

  const now = clockNow();
  const clientRef = `consent:${id}:${localParts(now, PRACTICE_TIME_ZONE).date}`;
  // Only sends the gate sent count (FD-75 decision 5): a blocked or failed one does not. A reserved one, still at its
  // provider, counts too: the gate reserves it before its first await, so a second item's request meanwhile sees it.
  // This item's own key today is the gate's to answer.
  const recent = db
    .prepare(
      `SELECT COUNT(*) FROM send_log WHERE patient_id = ? AND client_ref LIKE 'consent:%' AND client_ref != ?
         AND outcome IN ('sent', 'reserved') AND at > ?`,
    )
    .pluck()
    .get(patientId, clientRef, new Date(now.getTime() - REQUEST_EVERY_DAYS * DAY_MS).toISOString()) as number;
  if (recent > 0) throw new ContentError('consent_recently_requested', 409);
  const lang = p.preferred_language === 'es' ? 'es' : 'en';
  const conversation = conversationFor(deps, { channel: to.channel, address: to.address, patient_id: patientId }, actor).conversation;
  const decision = await sendThroughGate(deps, {
    conversationId: conversation.id,
    content: { body: consentRequestText(lang, p.first_name, getPracticeProfile(db, deps.log).name), ...(to.channel === 'email' ? { subject: SUBJECT[lang] } : {}) },
    author: actor,
    kind: 'proactive',
    client_ref: clientRef,
  });
  audit(db, actor, 'content.consent_request', id, { item: id, patient: patientId, outcome: decision.outcome });
  deps.log.info({ item: id, outcome: decision.outcome, reason: decision.outcome === 'blocked' ? decision.reason : null }, 'content consent requested');
  if (decision.outcome === 'failed') throw new ContentError('send_failed', 502);
  if (decision.outcome === 'sent') {
    const cur = getRowOrThrow(db, id);
    if (cur.featured_patient_id === patientId && cur.consent_state !== 'on_file') {
      db.prepare("UPDATE content_items SET consent_state = 'requested', consent_requested_at = ? WHERE id = ?").run(nowIso(), id);
    }
  }
  return { item: toItem(db, getRowOrThrow(db, id)), outcome: decision.outcome, reason: decision.outcome === 'blocked' ? decision.reason : null };
}
