// Ad leads and speed-to-lead (FD-73, spec §6.3 "a lead gets the assistant's first text within 60 seconds", D13).
//
// A platform posts each lead to FD-70's signed connector webhook (`adsWebhook` below), or the 5-minute reconcile reads
// it with `list_leads`. `receiveAdLead` stores it once per connector and platform lead id, in one IMMEDIATE transaction
// with everything else the lead opens: the SMS thread (email when there is no usable number; neither is `no_contact`),
// a private note with the name and message, the `lead_received` event, Front Office as team, FD-67's attribution and
// FD-69's web request. Then, without waiting, the assistant's fixed text goes through FD-16's gate with `client_ref`
// `web:<request>`: a reply to the person's own ask, at any hour, under a key that makes any retry the same send. A
// 15-second sweep retries a lead whose send threw before the gate decided, until 4 tries or its request is 10 minutes
// old (`failed`). The gate's own decision is final: blocked (an opt-out included) and failed are never sent again. A
// lead the reconcile finds more than 10 minutes after the platform took it is `late`: it opens everything else, so staff
// answer it in working hours, and gets no automatic text (PM consult 53). One conversation gets at most one
// speed-to-lead text in 24 hours of the practice clock, however many leads its number sends: a later lead inside them
// is `blocked` with nothing sent, and its request stays open for staff (FD-146).
//
// The row holds ids, states and the greeting (030): greetingName's reading of the first name and the language, so a
// retry after a restart greets as the first try would. Logs carry ids, states and codes: never a name, a number, an
// email or the message.

import { openWebRequest, webClientRef } from '../booking/webRequests.js';
import type { ConnectorWebhookHandler } from '../connectors/webhookHandlers.js';
import { addEvent, addNote, addressOk, updateConversation } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { conversationFor, sendThroughGate } from '../gate/gate.js';
import { AdLeadEvent, type AdLead, type AdLocale } from '../integrations/contracts/ads.js';
import { now as clockNow, nowIso } from '../lib/clock.js';
import { anyPhone } from '../lib/phone.js';
import { getPracticeProfile } from '../practice/profile.js';
import { recordAttribution } from '../site/store.js';
import { adLeadNote, greetingName, speedToLeadSubject, speedToLeadText } from './texts.js';

export const AD_LEAD_SWEEP_MS = 15_000;
export const AD_LEAD_RECONCILE_MS = 5 * 60_000;
/** A lead is retried until its web request is this old on the practice clock: the gate's own window for it. */
const RETRY_MS = 10 * 60_000;
const MAX_ATTEMPTS = 4;
/** A lead the reconcile finds this long after the platform took it gets no text: the sweep's own window. */
const LATE_MS = RETRY_MS;
/** The reconcile reads from its cursor less this, so a lead the platform listed late is still read. */
const OVERLAP_MS = 10 * 60_000;
/** A conversation gets at most one speed-to-lead text in this long of the practice clock. */
export const SPEED_TO_LEAD_ONCE_PER_MS = 24 * 60 * 60_000;
const PAGE = 200;
const SWEEP_BATCH = 100;
const CURSOR_KEY = 'ads_leads_cursor';
const SYSTEM: Actor = { kind: 'system' };
const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

export type SpeedOutcome = 'texted' | 'blocked' | 'failed' | 'pending';

/** The enabled `ads` connector's integration id: the one whose webhook secret FD-70's route verifies. */
export function adsConnectorId(db: Db): number | null {
  return (
    (db.prepare("SELECT id FROM integrations WHERE kind = 'connector' AND role = 'ads' AND enabled = 1 ORDER BY id LIMIT 1").pluck().get() as number | undefined) ?? null
  );
}

// ───────────── intake ─────────────

/** The number for SMS, else the email; each only as the channel would store it. */
function contactOf(lead: AdLead): { channel: 'sms' | 'email'; address: string } | null {
  const phone = anyPhone(lead.phone);
  if (phone !== null && addressOk('sms', phone)) return { channel: 'sms', address: phone };
  const email = lead.email?.trim().toLowerCase();
  if (email !== undefined && addressOk('email', email)) return { channel: 'email', address: email };
  return null;
}

/**
 * Stores a platform's lead once, with all it opens (see the top). A duplicate does nothing else. Sends nothing. `late`
 * (the reconcile's, never the webhook's) stores it as `late`, which no send or sweep ever texts.
 */
export function receiveAdLead(deps: Pick<AppDeps, 'db'>, connectorId: number, lead: AdLead, o: { late?: boolean } = {}): { id: number; duplicate: boolean } {
  const { db } = deps;
  const at = nowIso();
  return db
    .transaction((): { id: number; duplicate: boolean } => {
      const inserted = db
        .prepare(
          `INSERT INTO ad_leads (connector_id, external_id, campaign_id, platform, state, received_at, greeting_name, locale)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (connector_id, external_id) DO NOTHING`,
        )
        .run(connectorId, lead.id, lead.campaign_id, lead.platform, o.late === true ? 'late' : 'received', at, greetingName(lead.first_name) || null, lead.locale);
      if (inserted.changes === 0) {
        return { id: db.prepare('SELECT id FROM ad_leads WHERE connector_id = ? AND external_id = ?').pluck().get(connectorId, lead.id) as number, duplicate: true };
      }
      const id = Number(inserted.lastInsertRowid);
      const to = contactOf(lead);
      if (to === null) {
        db.prepare("UPDATE ad_leads SET state = 'no_contact' WHERE id = ?").run(id);
        return { id, duplicate: false };
      }
      const { conversation } = conversationFor(deps, to, SYSTEM);
      addNote(db, conversation.id, adLeadNote(lead.platform, lead), SYSTEM);
      // Our own id: a platform's ids can hold digit runs the event detail check refuses.
      addEvent(db, conversation.id, 'lead_received', { source: 'ad', lead: id }, SYSTEM, at);
      if (conversation.team_id === null) {
        const team = db.prepare("SELECT id FROM teams WHERE key = 'front_office'").pluck().get() as number | undefined;
        if (team !== undefined) updateConversation(db, conversation.id, { team_id: team }, SYSTEM);
      }
      recordAttribution(db, {
        source: 'ad_lead',
        conversation_id: conversation.id,
        ref: String(id),
        page_id: null,
        utm_source: lead.platform,
        utm_medium: 'lead_form',
        utm_campaign: lead.campaign_id,
      });
      const requestId = openWebRequest(db, 'ad_lead', conversation.id);
      db.prepare('UPDATE ad_leads SET conversation_id = ?, web_request_id = ? WHERE id = ?').run(conversation.id, requestId, id);
      return { id, duplicate: false };
    })
    .immediate();
}

// ───────────── the text ─────────────

// The sends running, per database and lead: a second ask meanwhile waits for the first.
const inFlight = new WeakMap<Db, Map<number, Promise<SpeedOutcome>>>();
// The last send queued, per database and conversation: a lead waits for the one ahead on its number, then reads its
// `texted`, so two leads at once send one text.
const lines = new WeakMap<Db, Map<number, Promise<unknown>>>();

interface PendingRow {
  state: string;
  conversation_id: number | null;
  web_request_id: number | null;
  greeting_name: string | null;
  locale: AdLocale;
  channel: string | null;
}

/**
 * Sends a received lead's text through the gate: author assistant, kind proactive, `client_ref` `web:<request>`, so
 * FD-69's fact makes it a reply at any hour while the gate's other rules (an opt-out among them) still apply. Sent is
 * `texted`, any block `blocked`, the provider's failure `failed`. A throw before the gate decides is `pending`: the
 * lead stays received for the sweep. Never rejects.
 */
export function sendSpeedToLead(deps: AppDeps, adLeadId: number): Promise<SpeedOutcome> {
  let flying = inFlight.get(deps.db);
  if (!flying) inFlight.set(deps.db, (flying = new Map()));
  const running = flying.get(adLeadId);
  if (running) return running;
  const map = flying;
  const p = inLine(deps, adLeadId).finally(() => map.delete(adLeadId));
  map.set(adLeadId, p);
  return p;
}

/** Runs the lead's send after any send queued on its conversation. Never rejects: sendOnce never does. */
function inLine(deps: AppDeps, id: number): Promise<SpeedOutcome> {
  let conversationId: number | null = null;
  try {
    conversationId = (deps.db.prepare('SELECT conversation_id FROM ad_leads WHERE id = ?').pluck().get(id) as number | null | undefined) ?? null;
  } catch {
    // noqa: BLE001 — sendOnce reads the row again and reports the failure by class; there is no line to wait on.
  }
  if (conversationId === null) return sendOnce(deps, id);
  let queued = lines.get(deps.db);
  if (!queued) lines.set(deps.db, (queued = new Map()));
  const map = queued;
  const key = conversationId;
  const p = (map.get(key) ?? Promise.resolve()).then(() => sendOnce(deps, id));
  map.set(key, p);
  void p.finally(() => {
    if (map.get(key) === p) map.delete(key);
  });
  return p;
}

/** Another lead on the conversation was texted in the last SPEED_TO_LEAD_ONCE_PER_MS of the practice clock. */
function textedRecently(db: Db, conversationId: number, id: number): boolean {
  const since = new Date(clockNow().getTime() - SPEED_TO_LEAD_ONCE_PER_MS).toISOString();
  return (
    db.prepare("SELECT 1 FROM ad_leads WHERE conversation_id = ? AND id <> ? AND state = 'texted' AND texted_at > ? LIMIT 1").get(conversationId, id, since) !==
    undefined
  );
}

async function sendOnce(deps: AppDeps, id: number): Promise<SpeedOutcome> {
  const { db, log } = deps;
  try {
    const row = db
      .prepare('SELECT l.state, l.conversation_id, l.web_request_id, l.greeting_name, l.locale, c.channel FROM ad_leads l LEFT JOIN conversations c ON c.id = l.conversation_id WHERE l.id = ?')
      .get(id) as PendingRow | undefined;
    if (!row) return 'failed';
    if (row.state !== 'received') return row.state === 'texted' ? 'texted' : row.state === 'blocked' ? 'blocked' : 'failed';
    if (row.conversation_id === null || row.web_request_id === null) return 'failed';
    if (textedRecently(db, row.conversation_id, id)) {
      // Nothing is sent and nothing reaches the gate; the request stays open, so staff answer it.
      const blocked = db.prepare("UPDATE ad_leads SET state = 'blocked' WHERE id = ? AND state = 'received'").run(id).changes > 0;
      if (blocked) log.info({ ad_lead_id: id, state: 'blocked', reason: 'recent_lead_text' }, 'ad lead');
      return 'blocked';
    }
    db.prepare("UPDATE ad_leads SET attempts = attempts + 1 WHERE id = ? AND state = 'received'").run(id);
    const practice = getPracticeProfile(db, log).name;
    const body = speedToLeadText(row.locale, row.greeting_name ?? '', practice);
    const d = await sendThroughGate(deps, {
      conversationId: row.conversation_id,
      content: { body, ...(row.channel === 'email' ? { subject: speedToLeadSubject(row.locale, practice) } : {}) },
      author: { kind: 'assistant' },
      kind: 'proactive',
      client_ref: webClientRef(row.web_request_id),
    });
    const state = d.outcome === 'sent' ? 'texted' : d.outcome === 'blocked' ? 'blocked' : 'failed';
    db.prepare("UPDATE ad_leads SET state = ?, texted_at = ? WHERE id = ? AND state = 'received'").run(state, state === 'texted' ? nowIso() : null, id);
    log.info(
      { ad_lead_id: id, state, ...(d.outcome === 'blocked' ? { reason: d.reason } : {}), ...(d.outcome === 'failed' ? { code: d.error } : {}) },
      'ad lead',
    );
    return state;
  } catch (err) {
    // noqa: BLE001 — the lead stays received and the sweep tries again under the same key. Class only.
    log.warn({ ad_lead_id: id, err_class: classOf(err) }, 'ad lead text failed');
    return 'pending';
  }
}

/** The webhook's nudge: the text goes now, without the route waiting for it. The sweep is the fallback. */
export function nudgeSpeedToLead(deps: AppDeps, adLeadId: number): void {
  void sendSpeedToLead(deps, adLeadId);
}

/** Waits for every send running on this database: stop() and tests. */
export async function settleAdLeadSends(deps: Pick<AppDeps, 'db'>): Promise<void> {
  const flying = inFlight.get(deps.db);
  while (flying && flying.size > 0) await Promise.all([...flying.values()]);
}

// ───────────── the sweep and the reconcile ─────────────

/**
 * The sweep's round: each received lead is sent again, or fails once it has had 4 tries or its request is past 10
 * minutes. A send in flight finishes first. An abort stops it between leads.
 */
export async function sweepAdLeads(deps: AppDeps, now: Date, signal?: AbortSignal): Promise<{ retried: number; failed: number }> {
  const { db, log } = deps;
  const rows = db
    .prepare(
      `SELECT l.id, l.attempts, w.created_at AS request_at FROM ad_leads l JOIN web_requests w ON w.id = l.web_request_id
        WHERE l.state = 'received' ORDER BY l.id LIMIT ?`,
    )
    .all(SWEEP_BATCH) as { id: number; attempts: number; request_at: string }[];
  let retried = 0;
  let failed = 0;
  for (const r of rows) {
    if (signal?.aborted) break;
    if (r.attempts >= MAX_ATTEMPTS || now.getTime() - Date.parse(r.request_at) > RETRY_MS) {
      await inFlight.get(db)?.get(r.id);
      const changed = db.prepare("UPDATE ad_leads SET state = 'failed' WHERE id = ? AND state = 'received'").run(r.id).changes;
      if (changed > 0) {
        failed += 1;
        log.info({ ad_lead_id: r.id, state: 'failed', attempts: r.attempts }, 'ad lead');
      }
      continue;
    }
    await sendSpeedToLead(deps, r.id);
    retried += 1;
  }
  return { retried, failed };
}

function readCursor(db: Db): string | null {
  const raw = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(CURSOR_KEY) as string | undefined;
  if (raw === undefined) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null;
  } catch {
    return null;
  }
}

function writeCursor(db: Db, at: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(CURSOR_KEY, JSON.stringify(at));
}

/**
 * Reads the platform's leads from the cursor less 10 minutes, stores each one the webhook lost, and sends their texts,
 * so a lost webhook is texted a little late rather than never. A lead the platform took more than 10 minutes before
 * this round's start (on the clock the cursor uses) is stored `late` and never texted: after an outage it can be days
 * old. The cursor moves to this round's start, or past a full page's last lead. With no `ads` connector, or a refused
 * call, it does nothing.
 */
export async function reconcileAdLeads(deps: AppDeps, signal?: AbortSignal): Promise<{ seen: number; added: number }> {
  const { db, log } = deps;
  const client = deps.connectors.forRole('ads');
  const connectorId = adsConnectorId(db);
  if (!client || connectorId === null) return { seen: 0, added: 0 };
  const startedAt = clockNow().toISOString();
  const since = new Date(Date.parse(readCursor(db) ?? startedAt) - OVERLAP_MS).toISOString();
  const res = await client.call('list_leads', { since, limit: PAGE }, signal);
  if (!res.ok) {
    log.warn({ code: res.code }, 'ad leads reconcile refused');
    return { seen: 0, added: 0 };
  }
  if (signal?.aborted) return { seen: 0, added: 0 };
  const leads = res.value.leads;
  const fresh: number[] = [];
  const late: number[] = [];
  const lateBefore = Date.parse(startedAt) - LATE_MS;
  for (const lead of leads) {
    const isLate = Date.parse(lead.created_at) < lateBefore;
    const r = receiveAdLead(deps, connectorId, lead, { late: isLate });
    if (!r.duplicate) (isLate ? late : fresh).push(r.id);
  }
  const last = leads[leads.length - 1];
  writeCursor(db, leads.length >= PAGE && last ? new Date(Date.parse(last.created_at) + OVERLAP_MS).toISOString() : startedAt);
  if (fresh.length + late.length > 0) log.info({ seen: leads.length, added: fresh.length + late.length, ad_lead_ids: fresh, late_ad_lead_ids: late }, 'ad leads reconciled');
  for (const id of fresh) {
    if (signal?.aborted) break;
    await sendSpeedToLead(deps, id);
  }
  return { seen: leads.length, added: fresh.length + late.length };
}

// ───────────── the webhook ─────────────

/**
 * FD-70's connector webhook for the `ads` role: the route has verified the enabled `ads` connector's secret and parsed
 * the event. The lead is stored inside the request; its text is nudged and goes after the reply. A duplicate is `ok`
 * and sends nothing.
 */
export const adsWebhook: ConnectorWebhookHandler<AdLeadEvent> = {
  role: 'ads',
  event: AdLeadEvent,
  async handle(deps, event) {
    const connectorId = adsConnectorId(deps.db);
    // Switched off since the route read it: the platform sends it again later.
    if (connectorId === null) return 'retry';
    const r = receiveAdLead(deps, connectorId, event.lead);
    deps.log.info({ ad_lead_id: r.id, duplicate: r.duplicate }, 'ad lead received');
    if (!r.duplicate) nudgeSpeedToLead(deps, r.id);
    return 'ok';
  },
};

// ───────────── the job ─────────────

/**
 * The 15-second sweep and the 5-minute reconcile (started and stopped by main.ts through jobs.ts), on real-time timers,
 * unref'd, each single-flight. `stop()` clears both timers, aborts a round in flight, waits for it and for any text
 * still sending, and never rejects.
 */
export function startAdLeads(deps: AppDeps, sweepMs = AD_LEAD_SWEEP_MS, reconcileMs = AD_LEAD_RECONCILE_MS): { stop(): Promise<void> } {
  const ctrl = new AbortController();
  let sweeping: Promise<void> | null = null;
  let reconciling: Promise<void> | null = null;
  const failed =
    (what: string) =>
    (err: unknown): void =>
      deps.log.warn({ err_class: classOf(err) }, `ad leads ${what} failed`);

  const sweep = (): void => {
    if (sweeping || ctrl.signal.aborted) return;
    sweeping = sweepAdLeads(deps, clockNow(), ctrl.signal)
      .then((r) => {
        if (r.failed > 0) deps.log.info(r, 'ad leads sweep');
      }, failed('sweep'))
      .finally(() => {
        sweeping = null;
      });
  };
  const reconcile = (): void => {
    if (reconciling || ctrl.signal.aborted) return;
    reconciling = reconcileAdLeads(deps, ctrl.signal)
      .then(() => undefined, failed('reconcile'))
      .finally(() => {
        reconciling = null;
      });
  };
  const sweepTimer = setInterval(sweep, sweepMs);
  sweepTimer.unref();
  const reconcileTimer = setInterval(reconcile, reconcileMs);
  reconcileTimer.unref();

  return {
    async stop() {
      clearInterval(sweepTimer);
      clearInterval(reconcileTimer);
      ctrl.abort();
      try {
        await Promise.allSettled([sweeping, reconciling]);
        await settleAdLeadSends(deps);
      } catch (err) {
        // noqa: BLE001 — stop() never rejects: main.ts stops the next job after this one. Class only.
        failed('stop')(err);
      }
    },
  };
}
