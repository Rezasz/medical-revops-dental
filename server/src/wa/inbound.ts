import type { Lead, WaInbound, WaSender } from '../contracts.js';
import {
  agentPhones,
  aiMayReply,
  findLeadForInbound,
  getSettings,
  insertLead,
  insertMessage,
  messageExists,
  pauseAiForHours,
  tx,
} from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { normalisePhone } from '../lib/phone.js';
import type { SentIds } from './sender.js';

export const POLITE_TEXT_REQUEST = 'Sorry, I can only read text messages here. Could you type your question?';

const PLACEHOLDERS: Record<NonNullable<WaInbound['media_kind']>, string> = {
  audio: '[voice note]',
  image: '[image]',
  video: '[file]',
  document: '[file]',
  sticker: '[file]',
  other: '[file]',
};

export interface InboundOpts {
  sender: Pick<WaSender, 'sendToLead'>;
  sentIds: SentIds;
  /** Quiet period after a lead's last message before the AI is called. */
  debounceMs?: number;
  /** The linked business account, so a chat with ourselves is never treated as a lead. */
  ownNumber(): string | null;
}

export interface Inbound {
  handle(msg: WaInbound): Promise<void>;
  stop(): void;
}

interface LeadTurn {
  timer: NodeJS.Timeout | null;
  running: boolean;
  again: boolean;
}

export function createInbound(deps: AppDeps, opts: InboundOpts): Inbound {
  const debounceMs = opts.debounceMs ?? 6_000;
  const turns = new Map<number, LeadTurn>();
  const politeInFlight = new Set<number>();
  let stopped = false;

  /** One AI turn per lead at a time; messages that land during a turn schedule one more after it. */
  async function runTurn(leadId: number, t: LeadTurn): Promise<void> {
    t.running = true;
    try {
      await deps.ai.onLeadMessages(leadId);
    } catch (err) {
      deps.log.error({ leadId, err: err instanceof Error ? err.name : 'error' }, 'ai turn failed');
    } finally {
      t.running = false;
    }
    if (stopped) return;
    if (t.again) {
      t.again = false;
      await runTurn(leadId, t);
    } else if (!t.timer) {
      turns.delete(leadId);
    }
  }

  function fire(leadId: number, t: LeadTurn): void {
    t.timer = null;
    if (t.running) {
      t.again = true;
      return;
    }
    void runTurn(leadId, t);
  }

  function schedule(leadId: number): void {
    if (stopped) return;
    let t = turns.get(leadId);
    if (!t) {
      t = { timer: null, running: false, again: false };
      turns.set(leadId, t);
    }
    if (t.timer) clearTimeout(t.timer);
    const turn = t;
    t.timer = setTimeout(() => fire(leadId, turn), debounceMs);
    t.timer.unref?.();
  }

  function ignoredNumber(phone: string): boolean {
    if (phone === opts.ownNumber() || phone === deps.env.WA_BUSINESS_NUMBER) return true;
    if (agentPhones(deps.db).has(phone)) return true;
    return getSettings(deps.db).ignore_numbers.some((n) => (normalisePhone(n) ?? n) === phone);
  }

  async function requestText(lead: Lead): Promise<void> {
    if (politeInFlight.has(lead.id)) return;
    const already = deps.db
      .prepare(`SELECT 1 FROM messages WHERE lead_id = ? AND author = 'system' AND text = ? LIMIT 1`)
      .get(lead.id, POLITE_TEXT_REQUEST);
    if (already) return;
    politeInFlight.add(lead.id);
    try {
      await opts.sender.sendToLead(lead.id, POLITE_TEXT_REQUEST, 'system');
    } finally {
      politeInFlight.delete(lead.id);
    }
  }

  /** Stores the message (and the lead if needed) in one transaction. */
  function store(msg: WaInbound, phone: string, text: string): { lead: Lead; wake: boolean; isNew: boolean } | null {
    return tx(deps.db, (db) => {
      if (msg.wa_message_id && messageExists(db, msg.wa_message_id)) return null;
      const match = findLeadForInbound(db, phone);

      if (msg.from_me) {
        // Typed on the business phone: the admin took over. Never creates a lead.
        if (match.kind === 'none') return null;
        insertMessage(db, { lead_id: match.lead.id, direction: 'out', author: 'admin', text, wa_message_id: msg.wa_message_id, created_at: msg.timestamp });
        if (match.kind === 'open') pauseAiForHours(db, match.lead.id, deps.env.AI_PAUSE_HOURS, 'admin');
        return { lead: match.lead, wake: false, isNew: false };
      }

      let lead: Lead;
      let isNew = false;
      if (match.kind === 'none') {
        const created = insertLead(db, { source: 'whatsapp', external_id: `${phone}:${Date.now()}`, phone, status: 'new' });
        if (!created) return null;
        lead = created;
        isNew = true;
      } else {
        lead = match.lead;
      }
      const stored = insertMessage(db, { lead_id: lead.id, direction: 'in', author: 'lead', text, wa_message_id: msg.wa_message_id, created_at: msg.timestamp });
      if (!stored) return null;
      // A personal contact's messages are kept but the AI never wakes for them.
      return { lead, wake: match.kind !== 'personal', isNew };
    });
  }

  return {
    async handle(msg) {
      if (msg.owner !== 'business') return;
      if (msg.chat_kind !== 'user' || !msg.remote_phone) return;
      const phone = msg.remote_phone;
      if (ignoredNumber(phone)) return;
      if (msg.from_me && opts.sentIds.has(msg.wa_message_id)) return;

      const placeholder = msg.media_kind ? PLACEHOLDERS[msg.media_kind] : null;
      const text = msg.text ? (placeholder ? `${placeholder} ${msg.text}` : msg.text) : placeholder;
      if (!text) return;

      const result = store(msg, phone, text);
      if (!result) return;
      // Typed on the business phone: the admin has taken over, nothing for the AI to answer.
      if (msg.from_me) return;
      if (!result.wake) return;
      if (msg.media_kind && !msg.text) {
        // The AI would only see a placeholder, so no turn; the lead is asked for text instead,
        // but only while the AI is the one talking to them.
        if (aiMayReply(result.lead)) {
          await requestText(result.lead).catch((err: unknown) =>
            deps.log.error({ leadId: result.lead.id, err: err instanceof Error ? err.name : 'error' }, 'text request failed'),
          );
        }
        return;
      }
      schedule(result.lead.id);
    },

    stop() {
      stopped = true;
      for (const t of turns.values()) if (t.timer) clearTimeout(t.timer);
      turns.clear();
    },
  };
}
