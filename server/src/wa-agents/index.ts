import type { AgentChatObserver, LeadStatus, WaInbound } from '../contracts.js';
import { changeLeadStatus, insertMessage, tx } from '../db/index.js';
import type { AppDeps } from '../deps.js';

// Same placeholders as the business pipeline (wa/inbound.ts), copied so wa-agents never imports wa/.
const PLACEHOLDERS: Record<NonNullable<WaInbound['media_kind']>, string> = {
  audio: '[voice note]',
  image: '[image]',
  video: '[file]',
  document: '[file]',
  sticker: '[file]',
  other: '[file]',
};

/**
 * Only the error's class name: SQLite messages (constraints, triggers) can quote stored values,
 * i.e. the chat text or the lead's phone. A name that is not a plain identifier is not trusted either.
 */
function errName(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  return /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) ? name : 'Error';
}

/**
 * Reads an agent's own WhatsApp (spec §6). Everything except a 1:1 chat with a lead currently
 * assigned to that agent is the agent's private life: it is dropped before any storing or logging.
 */
export function createAgentObserver(deps: AppDeps): AgentChatObserver {
  return {
    async onAgentMessage(agentId, msg) {
      // No DB read and no log line before these checks.
      if (msg.owner !== `agent:${agentId}`) return;
      if (msg.chat_kind !== 'user' || msg.remote_phone === null) return;

      const placeholder = msg.media_kind ? PLACEHOLDERS[msg.media_kind] : null;
      const text = msg.text ? (placeholder ? `${placeholder} ${msg.text}` : msg.text) : placeholder;
      if (!text) return;
      const phone = msg.remote_phone;

      // Set once the chat is known to be with this agent's lead. Until then a failure is as private
      // as the chat itself, so it is not logged at all.
      let matched: number | null = null;
      try {
        const leadId = tx(deps.db, (db) => {
          const lead = db
            .prepare(
              `SELECT id, status FROM leads
               WHERE phone = ? AND agent_id = ? AND demo = 0 AND status IN ('handed_over', 'contacted', 'viewing')
               ORDER BY created_at DESC, id DESC LIMIT 1`,
            )
            .get(phone, agentId) as { id: number; status: LeadStatus } | undefined;
          if (!lead) return null;
          matched = lead.id;
          const stored = insertMessage(db, {
            lead_id: lead.id,
            direction: msg.from_me ? 'out' : 'in',
            author: msg.from_me ? 'agent' : 'lead',
            agent_id: agentId,
            text,
            wa_message_id: msg.wa_message_id,
            created_at: msg.timestamp,
          });
          if (!stored) return null;
          // The agent's first message is the first contact; reports time it from this event.
          if (msg.from_me && lead.status === 'handed_over') changeLeadStatus(db, lead.id, 'contacted', 'agent', agentId);
          return lead.id;
        });
        if (leadId !== null) deps.log.debug({ agentId, leadId }, 'agent chat message stored');
      } catch (err) {
        if (matched !== null) deps.log.error({ agentId, leadId: matched, err: errName(err) }, 'agent chat message failed');
      }
    },
  };
}
