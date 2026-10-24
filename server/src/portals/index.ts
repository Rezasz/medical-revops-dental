import { CATEGORIES, type PortalSource } from '../contracts.js';
import {
  aiMayReply,
  getLead,
  getPlaybook,
  insertLead,
  insertMessage,
  nowIso,
  updateLeadFields,
  type Db,
} from '../db/index.js';
import type { AppDeps, Portals } from '../deps.js';
import { normalisePhone } from '../lib/phone.js';
import { SOURCE_LABELS } from '../handover/match.js';
import { formatPortalAgentRef, parsePortalAgentRef } from '../lib/portalRef.js';
import { fillTemplate } from '../lib/template.js';
import { parsers as defaultParsers } from './parsers.js';
import type { NormalisedPortalLead, PortalParser } from './types.js';

export type { NormalisedPortalLead, PortalParser } from './types.js';

export const OPENING_DELAY_MIN_MS = 30_000;
export const OPENING_DELAY_MAX_MS = 90_000;
/**
 * A failed send (WhatsApp not linked, transient error) is retried in-process a few times so a
 * lead is not left waiting for the next restart; after that resumePending picks it up.
 */
export const OPENING_RETRY_MS = 5 * 60_000;
export const OPENING_MAX_RETRIES = 3;

const PORTAL_SOURCES_SQL = `('bayut', 'propertyfinder')`;

const NEUTRAL_OPENING =
  'Hi {lead_name}, thanks for getting in touch with Prima. What are you looking for: an off-plan property, a ready property to buy, or a rental?';

export interface PortalsOptions {
  parsers?: Record<PortalSource, PortalParser>;
  /** [0, 1) like Math.random; injected to test both ends of the 30–90 s delay. */
  random?: () => number;
  retryMs?: number;
}

export interface PortalsService extends Portals {
  /** Everything after parsing. Exposed so tests can feed our own type instead of a provider payload. */
  ingestNormalised(
    lead: NormalisedPortalLead,
    rawPayload: unknown,
  ): Promise<{ status: 200 | 202; lead_id: number | null }>;
}

const LOG_MAX_KEYS = 20;
const LOG_MAX_KEY_LENGTH = 40;

/** Bounded: a hostile payload with thousands (or huge, or personal-data) keys must not fill the log. */
function topLevelKeys(payload: unknown): { keys: string[] | string; key_count?: number } {
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const all = Object.keys(payload);
    return { keys: all.slice(0, LOG_MAX_KEYS).map((k) => k.slice(0, LOG_MAX_KEY_LENGTH)), key_count: all.length };
  }
  return { keys: Array.isArray(payload) ? 'array' : typeof payload };
}

function storeInbox(db: Db, source: PortalSource, payload: unknown): void {
  db.prepare('INSERT INTO portal_inbox (source, raw_payload, created_at) VALUES (?, ?, ?)').run(
    source,
    JSON.stringify(payload ?? null),
    nowIso(),
  );
}

export function createPortals(deps: AppDeps, opts: PortalsOptions = {}): PortalsService {
  const parsers = opts.parsers ?? defaultParsers;
  const random = opts.random ?? Math.random;
  const retryMs = opts.retryMs ?? OPENING_RETRY_MS;
  /** Leads with an opening already scheduled or in flight, so a resume cannot double-schedule. */
  const scheduled = new Set<number>();

  const openingDelayMs = (): number =>
    OPENING_DELAY_MIN_MS + Math.floor(random() * (OPENING_DELAY_MAX_MS - OPENING_DELAY_MIN_MS));

  function openingText(leadId: number): string | null {
    const lead = getLead(deps.db, leadId);
    if (!lead) return null;
    const values = { lead_name: lead.name, listing_ref: lead.listing_ref };
    const playbook = lead.category && CATEGORIES.includes(lead.category) ? getPlaybook(deps.db, lead.category) : null;
    const text = playbook ? fillTemplate(playbook.opening_message, values) : '';
    return text || fillTemplate(NEUTRAL_OPENING, values);
  }

  function conversationStarted(leadId: number): boolean {
    return (
      deps.db
        .prepare(`SELECT 1 FROM messages WHERE lead_id = ? AND (wa_message_id IS NOT NULL OR direction = 'out') LIMIT 1`)
        .get(leadId) !== undefined
    );
  }

  async function sendOpening(leadId: number, attempt: number): Promise<void> {
    let retry = false;
    try {
      const lead = getLead(deps.db, leadId);
      // Already opened, taken over, closed or paused meanwhile (e.g. the lead wrote first): do nothing.
      if (!lead || lead.opening_sent_at || lead.status !== 'new' || !aiMayReply(lead)) return;
      // The lead already wrote on WhatsApp or someone already answered: a canned greeting would be a second one.
      // The portal enquiry is stored without a wa_message_id, so it does not count.
      if (conversationStarted(leadId)) return;
      const text = openingText(leadId);
      if (!text) return;
      const res = await deps.waSender.sendToLead(leadId, text, 'ai');
      if (res.ok) {
        updateLeadFields(deps.db, leadId, { opening_sent_at: nowIso() });
      } else if (res.error !== 'not_on_whatsapp') {
        // not_on_whatsapp already raised "Needs you"; retrying can never succeed.
        deps.log.warn({ leadId, error: res.error, attempt }, 'portal opening not sent');
        retry = true;
      }
    } catch (err) {
      deps.log.error({ leadId, err: err instanceof Error ? err.name : 'unknown' }, 'portal opening failed');
      retry = true;
    } finally {
      scheduled.delete(leadId);
    }
    if (retry && attempt < OPENING_MAX_RETRIES) scheduleOpening(leadId, retryMs, attempt + 1);
  }

  function scheduleOpening(leadId: number, delayMs: number, attempt = 0): void {
    if (scheduled.has(leadId)) return;
    scheduled.add(leadId);
    const timer = setTimeout(() => void sendOpening(leadId, attempt), delayMs);
    // A pending opening must not keep a shutting-down process alive; the next start resumes it.
    timer.unref();
  }

  function ensureBitrix(leadId: number, message?: string): Promise<void> {
    return deps.bitrix.ensureLead(leadId, message).catch((err: unknown) => {
      deps.log.error({ leadId, err: err instanceof Error ? err.name : 'unknown' }, 'bitrix ensureLead failed');
    });
  }

  async function ingestNormalised(
    n: NormalisedPortalLead,
    rawPayload: unknown,
  ): Promise<{ status: 200 | 202; lead_id: number | null }> {
    const phone = normalisePhone(n.phone);
    const externalId = typeof n.external_id === 'string' ? n.external_id.trim() : '';
    if (!phone || !externalId) {
      // A buggy parser must not create a lead we cannot message or dedupe.
      deps.log.warn({ source: n.source, phone_ok: Boolean(phone), id_ok: Boolean(externalId) }, 'portal lead unusable');
      storeInbox(deps.db, n.source, rawPayload);
      return { status: 202, lead_id: null };
    }

    const message = n.message?.trim() || null;
    const lead = deps.db.transaction(() => {
      const created = insertLead(deps.db, {
        source: n.source,
        external_id: externalId,
        phone,
        name: n.name?.trim() || null,
        email: n.email?.trim() || null,
        category: n.category,
        listing_ref: n.listing_ref?.trim() || null,
        portal_agent_ref: formatPortalAgentRef(parsePortalAgentRef(n.portal_agent_ref)),
        raw_payload: rawPayload,
        status: 'new',
      });
      if (created && message) insertMessage(deps.db, { lead_id: created.id, direction: 'in', author: 'lead', text: message });
      return created;
    })();
    // Repeated delivery: nothing else happens.
    if (!lead) return { status: 200, lead_id: null };

    void deps.notifier.notify(
      { role: 'admin' },
      {
        title: `New ${SOURCE_LABELS[n.source]} lead`,
        body: `${lead.name ?? lead.phone}${message ? `: ${message}` : ''}`,
        url: `/leads/${lead.id}`,
        tag: `lead-${lead.id}`,
      },
    );
    void ensureBitrix(lead.id, message ?? undefined);
    scheduleOpening(lead.id, openingDelayMs());
    return { status: 200, lead_id: lead.id };
  }

  return {
    ingestNormalised,

    async receive(source, payload) {
      let parsed: NormalisedPortalLead | null = null;
      try {
        parsed = parsers[source](payload);
      } catch (err) {
        deps.log.error({ source, err: err instanceof Error ? err.name : 'unknown' }, 'portal parser threw');
      }
      if (!parsed || parsed.source !== source) {
        storeInbox(deps.db, source, payload);
        // Top-level keys only: values are personal data.
        deps.log.info({ source, ...topLevelKeys(payload) }, 'portal payload kept unparsed');
        return { status: 202, lead_id: null };
      }
      return ingestNormalised(parsed, payload);
    },

    async resumePending() {
      const openings = deps.db
        .prepare(
          `SELECT id FROM leads
           WHERE source IN ${PORTAL_SOURCES_SQL} AND opening_sent_at IS NULL AND status = 'new'
             AND (attention_reason IS NULL OR attention_reason NOT LIKE 'not_on_whatsapp%')
           ORDER BY id`,
        )
        .pluck()
        .all() as number[];
      for (const id of openings) scheduleOpening(id, openingDelayMs());

      const unsynced = deps.db
        .prepare(`SELECT id FROM leads WHERE source IN ${PORTAL_SOURCES_SQL} AND bitrix_sync_error IS NOT NULL ORDER BY id`)
        .pluck()
        .all() as number[];
      // One at a time and detached: a slow Bitrix must not hold up startup.
      void (async () => {
        for (const id of unsynced) await ensureBitrix(id);
      })();
    },
  };
}
