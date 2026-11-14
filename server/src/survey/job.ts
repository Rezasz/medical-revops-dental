// The survey job (FD-84, spec §6.11). Each tick does four things in this order: closes the answers' window (a sent
// survey unanswered for 72 hours expires); reads the new resolutions and queues one `due` row for each that is eligible;
// sends the rows whose time has come, through the send gate; and, while the survey is off, passes over what it finds.
//
// The queue reads `status` events after a cursor (the `survey_cursor` setting). The cursor starts at the newest event
// of the first tick, and moves past every event it reads, so a thread resolved before the survey was on is never asked
// later. A skipped resolve writes no row. Eligibility is surveySkip's; this file only gathers its facts.
//
// A send is claimed `due → sending` in one guarded UPDATE, then goes through sendThroughGate as a proactive 'review'
// send under the client_ref `survey:<id>`. The gate never reopens a thread (only an inbound does), so nothing here writes
// a status. Logs carry counts and reasons: never an address, a score or a text.

import type { AppDeps } from '../deps.js';
import { type IsoTime } from '../contracts.js';
import { addressKey, sendThroughGate } from '../gate/gate.js';
import { isOptedOut } from '../gate/optOut.js';
import { now as clockNow } from '../lib/clock.js';
import { getPracticeProfile } from '../practice/profile.js';
import { episodeEnding } from '../reports/episodes.js';
import { surveySkip } from './eligible.js';
import { readCursor, readSurveySettings, writeCursor } from './settings.js';
import { SURVEY_SUBJECT, SURVEY_TEXT, surveyLang } from './texts.js';
import type { Channel } from '../contracts.js';

const MINUTE_MS = 60_000;
/** A survey is open to an answer for this long after it was sent. */
const ANSWER_WINDOW_MS = 72 * 60 * MINUTE_MS;
/** Resolutions read in a tick, and surveys sent in one. */
const QUEUE_BATCH = 500;
const SEND_BATCH = 200;
const EVERY_MS = 60_000;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

export interface SurveyTick {
  queued: number;
  sent: number;
  skipped: number;
  expired: number;
}

interface Resolve {
  id: number;
  conversation_id: number;
  at: IsoTime;
  channel: Channel | null;
  address: string | null;
  demo: number;
}

/** Counts a tick keeps, and the reasons of what it skipped. */
class Tally {
  readonly counts: SurveyTick = { queued: 0, sent: 0, skipped: 0, expired: 0 };
  readonly reasons: Record<string, number> = {};
  skip(reason: string, n = 1): void {
    this.counts.skipped += n;
    this.reasons[reason] = (this.reasons[reason] ?? 0) + n;
  }
}

/** A sent survey whose 72 hours are over is closed to answers. */
function expire(deps: AppDeps, now: Date): number {
  const cutoff = new Date(now.getTime() - ANSWER_WINDOW_MS).toISOString();
  return deps.db.prepare("UPDATE survey_requests SET state = 'expired' WHERE state = 'sent' AND sent_at <= ?").run(cutoff).changes;
}

/** The `via` of every hand-off in the episode: a card's (`card:<id>`), a placed scenario's key, or a hint's. */
function viasOf(deps: AppDeps, conversationId: number, from: IsoTime, to: IsoTime): string[] {
  const vias = deps.db
    .prepare("SELECT json_extract(detail, '$.via') FROM conversation_events WHERE conversation_id = ? AND type = 'handoff' AND at >= ? AND at <= ?")
    .pluck()
    .all(conversationId, from, to) as (string | null)[];
  return vias.filter((v): v is string => typeof v === 'string');
}

/**
 * Reads the resolutions after the cursor and queues the eligible ones. Synchronous: each resolve and the cursor's move
 * are one transaction, so a crash never leaves a resolve queued twice or lost.
 */
function queue(deps: AppDeps, now: Date, delayMinutes: number, on: boolean, tally: Tally): void {
  const { db } = deps;
  const newest = (db.prepare('SELECT MAX(id) FROM conversation_events').pluck().get() as number | null) ?? 0;
  const cursor = readCursor(db);
  // The first tick, and any tick while the survey is off, only moves the cursor.
  if (cursor === null || !on) {
    if (cursor !== newest) writeCursor(db, newest);
    return;
  }
  const resolves = db
    .prepare(
      `SELECT e.id, e.conversation_id, e.at, c.channel, c.address, c.demo FROM conversation_events e
         JOIN conversations c ON c.id = e.conversation_id
        WHERE e.id > ? AND e.id <= ? AND e.type = 'status' AND json_extract(e.detail, '$.to') = 'resolved' AND c.kind = 'patient'
        ORDER BY e.id LIMIT ?`,
    )
    .all(cursor, newest, QUEUE_BATCH) as Resolve[];
  const profile = getPracticeProfile(db, deps.log);
  for (const e of resolves) {
    db.transaction(() => {
      const ep = episodeEnding(db, e.conversation_id, e.at, now, profile);
      const key = addressKey(e.channel ?? 'none', e.address ?? '');
      const last = db.prepare("SELECT MAX(created_at) FROM survey_requests WHERE address_key = ? AND state != 'skipped'").pluck().get(key) as IsoTime | null;
      const why =
        ep === null
          ? 'no_episode'
          : surveySkip(
              {
                channel: e.channel,
                demo: e.demo === 1,
                vias: viasOf(deps, e.conversation_id, ep.start, e.at),
                lastSurveyAt: last,
                optedOut: e.channel !== null && e.address !== null && isOptedOut(db, e.channel, e.address),
              },
              now,
            );
      if (why !== null || ep === null) tally.skip(why ?? 'no_episode');
      else {
        const sendAt = new Date(Date.parse(e.at) + delayMinutes * MINUTE_MS).toISOString();
        tally.counts.queued += db
          .prepare(
            `INSERT INTO survey_requests (conversation_id, resolved_at, handled_by, channel, address_key, state, send_at, created_at)
             VALUES (?, ?, ?, ?, ?, 'due', ?, ?) ON CONFLICT (conversation_id, resolved_at) DO NOTHING`,
          )
          .run(e.conversation_id, e.at, ep.handled_by, e.channel, key, sendAt, now.toISOString()).changes;
      }
      writeCursor(db, e.id);
    }).immediate();
  }
  // Fewer than a batch: everything up to `newest` has been read, resolves or not.
  if (resolves.length < QUEUE_BATCH && (resolves.at(-1)?.id ?? cursor) < newest) writeCursor(db, newest);
}

/**
 * The gate's key for this survey's next attempt: `survey:<id>` first. A send held back for the window is a decision the
 * gate replays for the same key, so each later attempt takes a key of its own (`survey:<id>:2`), and a send that is
 * still in flight or answered keeps its key, so a retry after a crash replays its decision and sends nothing twice.
 */
function clientRefFor(deps: AppDeps, id: number): string {
  const held = deps.db
    .prepare("SELECT COUNT(*) FROM send_log WHERE (client_ref = ? OR (client_ref >= ? AND client_ref < ?)) AND outcome = 'blocked' AND reason = 'outside_window'")
    .pluck()
    .get(`survey:${id}`, `survey:${id}:`, `survey:${id};`) as number;
  return held === 0 ? `survey:${id}` : `survey:${id}:${held + 1}`;
}

/** Ends a claimed send: only a row still `sending` is settled, so a row is settled once. */
function settle(deps: AppDeps, id: number, to: { state: 'sent'; sent_at: string; message_id: number } | { state: 'skipped'; reason: string } | { state: 'due'; send_at: string }): void {
  const { db } = deps;
  if (to.state === 'sent') db.prepare("UPDATE survey_requests SET state = 'sent', sent_at = ?, message_id = ? WHERE id = ? AND state = 'sending'").run(to.sent_at, to.message_id, id);
  else if (to.state === 'skipped') db.prepare("UPDATE survey_requests SET state = 'skipped', reason = ? WHERE id = ? AND state = 'sending'").run(to.reason, id);
  else db.prepare("UPDATE survey_requests SET state = 'due', send_at = ? WHERE id = ? AND state = 'sending'").run(to.send_at, id);
}

async function sendOne(deps: AppDeps, now: Date, id: number, conversationId: number, tally: Tally): Promise<void> {
  const { db } = deps;
  const c = db.prepare('SELECT channel, patient_id, status FROM conversations WHERE id = ?').get(conversationId) as { channel: Channel; patient_id: string | null; status: string } | undefined;
  if (c === undefined) {
    // Removed after the claim: the row ends as the send's own catch ends it, and the tick goes on to the next row
    settle(deps, id, { state: 'skipped', reason: 'failed' });
    tally.skip('failed');
    deps.log.warn({ survey_id: id, err_class: 'ConversationMissing' }, 'survey conversation missing');
    return;
  }
  // PM consult 61, Q3: the survey asks about a finished episode. A thread the patient has reopened is in a new exchange,
  // where a bare "1" may be meant for another offer. The skipped row counts for no recent survey, so the next resolve is asked.
  if (c.status !== 'resolved') {
    settle(deps, id, { state: 'skipped', reason: 'reopened' });
    tally.skip('reopened');
    return;
  }
  const lang = surveyLang(db, c.patient_id);
  try {
    const decision = await sendThroughGate(deps, {
      conversationId,
      content: { body: SURVEY_TEXT[lang], ...(c.channel === 'email' ? { subject: SURVEY_SUBJECT[lang] } : {}) },
      author: { kind: 'workflow', key: 'survey' },
      kind: 'proactive',
      workflow: { key: 'survey', priority: 'review' },
      client_ref: clientRefFor(deps, id),
    });
    if (decision.outcome === 'sent') {
      settle(deps, id, { state: 'sent', sent_at: now.toISOString(), message_id: decision.message.id });
      tally.counts.sent += 1;
    } else if (decision.outcome === 'blocked' && decision.reason === 'outside_window' && decision.next_window_at !== null) {
      // The window opens again: the survey waits for it. Any other refusal ends it, since a survey is never pushed
      // into a later day.
      settle(deps, id, { state: 'due', send_at: decision.next_window_at });
    } else {
      const reason = decision.outcome === 'blocked' ? decision.reason : 'failed';
      settle(deps, id, { state: 'skipped', reason });
      tally.skip(reason);
    }
  } catch (err) {
    settle(deps, id, { state: 'skipped', reason: 'failed' });
    tally.skip('failed');
    deps.log.warn({ survey_id: id, err_class: classOf(err) }, 'survey send threw');
  }
}

async function sendDue(deps: AppDeps, now: Date, tally: Tally, signal: AbortSignal | undefined): Promise<void> {
  const { db } = deps;
  const due = db
    .prepare("SELECT id, conversation_id FROM survey_requests WHERE state = 'due' AND send_at <= ? ORDER BY send_at, id LIMIT ?")
    .all(now.toISOString(), SEND_BATCH) as { id: number; conversation_id: number }[];
  for (const d of due) {
    if (signal?.aborted) return;
    // Another tick (or a process) may hold this row: only the one whose UPDATE changes it sends.
    if (db.prepare("UPDATE survey_requests SET state = 'sending' WHERE id = ? AND state = 'due'").run(d.id).changes !== 1) continue;
    await sendOne(deps, now, d.id, d.conversation_id, tally);
  }
}

/**
 * One pass. `now` is the tick's instant: the delay, the 72 hours and the rows' times are all read against it. The
 * result counts what the pass did: surveys queued and sent, resolutions and sends skipped, and answers' windows closed.
 */
export async function runSurveyTick(deps: AppDeps, now: Date, signal?: AbortSignal): Promise<SurveyTick> {
  const settings = readSurveySettings(deps.db);
  const tally = new Tally();
  tally.counts.expired = expire(deps, now);
  queue(deps, now, settings.delay_minutes, settings.enabled, tally);
  if (settings.enabled) await sendDue(deps, now, tally, signal);
  else {
    // Switched off: what was queued is dropped, never sent late when the survey is switched on again.
    const dropped = deps.db.prepare("UPDATE survey_requests SET state = 'skipped', reason = 'off' WHERE state = 'due'").run().changes;
    if (dropped > 0) tally.skip('off', dropped);
  }
  const { counts } = tally;
  if (counts.queued + counts.sent + counts.skipped + counts.expired > 0) deps.log.info({ ...counts, reasons: tally.reasons }, 'survey tick');
  return counts;
}

/**
 * Starts the job: rows left `sending` by a process that stopped go back to `due` (nothing is in flight in a new
 * process, and the gate's client_ref replays the first decision, so nothing goes twice), then a tick at once and one
 * every minute, each single-flight and unref'd. `stop()` stops the timer, ends a round in flight at its next survey and
 * waits for it.
 */
export function startSurveyJob(deps: AppDeps, opts: { intervalMs?: number } = {}): { stop(): Promise<void> } {
  const back = deps.db.prepare("UPDATE survey_requests SET state = 'due' WHERE state = 'sending'").run().changes;
  if (back > 0) deps.log.info({ count: back }, 'survey sends recovered');
  const ctrl = new AbortController();
  let current: Promise<void> | null = null;
  let stopped = false;
  const tick = (): void => {
    if (stopped || current) return;
    current = runSurveyTick(deps, clockNow(), ctrl.signal)
      .then(() => undefined)
      .catch((err: unknown) => deps.log.warn({ err_class: classOf(err) }, 'survey tick threw'))
      .finally(() => {
        current = null;
      });
  };
  tick();
  const timer = setInterval(tick, opts.intervalMs ?? EVERY_MS);
  timer.unref();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      ctrl.abort();
      await current;
    },
  };
}
