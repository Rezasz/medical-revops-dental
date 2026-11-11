// The send gate's decisions (spec §6.3), pure: the gate gathers the facts in its transaction and asks here. The rules
// are checked in order and the first that fails is the reason. A reply to the patient's own new message skips the
// proactive rules (5–6 and 8–9): new means newer than a person's latest message that reached them for a person's or
// the system's reply, than a person's or the assistant's for the assistant's, and than any practice message for any
// other author. The address and the allowlist apply to every send, and the cap to every assistant message. An opt-out
// (rule 4) holds back replies too, unless the patient wrote after opting out.
// Two exceptions, each set only by the gate for the one message it builds itself, never by a field of a request: its
// confirmation of an opt-out passes rule 4 as a reply (it answers the STOP itself); and its emergency message (the 911)
// is a reply whatever practice message came after the patient's, while that message is at most REPLY_WINDOW_MS old, and
// rule 7's cap never holds it. Rules 1, 2 and 4 hold for both, and a stale emergency message is proactive like any other.

import {
  OUTREACH_PRIORITIES,
  type BlockReason,
  type Channel,
  type ConversationActor,
  type IsoTime,
  type OutreachPriority,
  type PracticeProfile,
} from '../contracts.js';
import { inSendWindow, nextWindowStart } from './window.js';

/** The assistant's messages in one conversation: past this a person takes over, whatever the conversation says. */
export const AI_REPLY_LIMIT = 20;
/** A reply is honoured to a patient message at most this old. */
export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Proactive messages per patient: one a practice day, three in the last seven. */
export const DAILY_CAP = 1;
export const WEEKLY_CAP = 3;
export const WEEK_DAYS = 7;
/** A workflow's sends a practice day when `outreach_batch_caps` names no cap of its own. */
export const DEFAULT_BATCH_CAP = 50;

export interface RuleConversation {
  kind: 'patient' | 'operations';
  channel: Channel | null;
  address: string | null;
  last_inbound_at: IsoTime | null;
  /** when the practice's latest message that reached the patient was written (FD-14) */
  last_outbound_at: IsoTime | null;
}

/** What the rules read, gathered by the gate in the transaction that reserves the send. */
export interface GateFacts {
  conversation: RuleConversation;
  /** the address is normalised for its channel */
  addressValid: boolean;
  /** the channel registry has a provider for the channel */
  hasProvider: boolean;
  /** DATA_MODE=fictional */
  fictional: boolean;
  /** the address is on the demo allowlist */
  allowlisted: boolean;
  optedOut: boolean;
  /** when the address opted out (null when not opted out, or not known) */
  optedOutAt: IsoTime | null;
  /** the send is the gate's own confirmation of an opt-out, which only the gate sets: no field of a request can set it */
  confirmsOptOut: boolean;
  /** the send is the gate's own emergency message (the 911), which only the gate sets: no field of a request can set it */
  emergency: boolean;
  /** when the latest message a person wrote (not the assistant, the system or a workflow) that reached the patient was written */
  lastPersonOutboundAt: IsoTime | null;
  /** when the latest message a person or the assistant wrote (not the system or a workflow) that reached the patient was written */
  lastPersonOrAssistantOutboundAt: IsoTime | null;
  /** "Pause all outreach" */
  paused: boolean;
  /** assistant messages since the conversation last opened or last had a staff or business-phone message */
  assistantMessages: number;
  /** the priorities of the patient's proactive sends this practice day (null: not a workflow's), blocked ones left out */
  patientToday: readonly (OutreachPriority | null)[];
  /** the patient's proactive sends in the last WEEK_DAYS practice days, today included, blocked ones left out */
  patientWeek: number;
  /** the request's workflow's sends this practice day, blocked ones left out */
  workflowToday: number;
  /** the request's workflow's daily cap */
  batchCap: number;
}

export interface RuleRequest {
  kind: 'reply' | 'proactive';
  author: ConversationActor;
  workflow?: { key: string; priority: OutreachPriority } | undefined;
}

export type Verdict =
  | { allowed: true; kind: 'reply' | 'proactive' }
  | { allowed: false; kind: 'reply' | 'proactive'; reason: BlockReason; next_window_at: Date | null };

/**
 * Rule 3's authors whose reply is compared only with a person's latest message (`lastPersonOutboundAt`). The assistant's
 * is compared with a person's or its own (`lastPersonOrAssistantOutboundAt`). Any other author, a new kind included, is
 * compared with every practice message that reached the patient: the strict rule.
 */
const ANSWERED_BY_PEOPLE_ONLY: ReadonlySet<string> = new Set<ConversationActor['kind']>(['staff', 'business_phone', 'system']);

const rank = (p: OutreachPriority): number => OUTREACH_PRIORITIES.indexOf(p);
const newer = (a: IsoTime | null, b: IsoTime | null): boolean => a !== null && b !== null && Date.parse(a) > Date.parse(b);

/**
 * Rule 3: a reply is honoured only when the patient's latest message is newer than the practice's latest message that
 * reached them, and at most REPLY_WINDOW_MS old. Any other "reply" is proactive.
 */
export function effectiveKind(kind: 'reply' | 'proactive', c: Pick<RuleConversation, 'last_inbound_at' | 'last_outbound_at'>, now: Date): 'reply' | 'proactive' {
  if (kind !== 'reply' || c.last_inbound_at === null) return 'proactive';
  const inbound = Date.parse(c.last_inbound_at);
  if (c.last_outbound_at !== null && !(inbound > Date.parse(c.last_outbound_at))) return 'proactive';
  return now.getTime() - inbound <= REPLY_WINDOW_MS ? 'reply' : 'proactive';
}

/** Rule 8's daily part: the first send of the day keeps it, except that a waitlist offer may take a lower priority's day. */
function dayTaken(req: RuleRequest, today: readonly (OutreachPriority | null)[]): boolean {
  if (today.length < DAILY_CAP) return false;
  const offer = req.workflow?.priority === 'waitlist_offer';
  const only = today.length === DAILY_CAP ? today[0] : undefined;
  return !(offer && only !== undefined && only !== null && rank(only) > rank('waitlist_offer'));
}

export function decide(req: RuleRequest, facts: GateFacts, now: Date, profile: PracticeProfile): Verdict {
  const c = facts.conversation;
  // 3. Is this a reply to the patient's own new message? A person's or the system's is compared only with a person's:
  // the assistant's, the system's and a workflow's messages do not answer the patient for them. Those are a holding
  // message, a draft's acknowledgement, a card's fixed message such as the 911, the WhatsApp text request, an opt-out
  // confirmation and a reminder; the spec's human and draft policies put one before every staff answer, and a
  // confirmation follows the 911. The assistant's is compared with a person's or its own: a waitlist offer or a
  // confirmation sent in the same seconds is not an answer (FD-109). Any other author, with every practice message.
  // The gate's emergency message with none: the patient's message is all that counts.
  const answeredAt = facts.emergency
    ? null
    : ANSWERED_BY_PEOPLE_ONLY.has(req.author.kind)
      ? facts.lastPersonOutboundAt
      : req.author.kind === 'assistant'
        ? facts.lastPersonOrAssistantOutboundAt
        : c.last_outbound_at;
  const kind = effectiveKind(req.kind, { last_inbound_at: c.last_inbound_at, last_outbound_at: answeredAt }, now);
  const block = (reason: BlockReason, next: Date | null = null): Verdict => ({ allowed: false, kind, reason, next_window_at: next });
  const proactive = kind === 'proactive';

  // 1. A patient thread with a valid address, on a channel with a provider.
  if (c.kind !== 'patient' || c.channel === null || c.address === null || !facts.addressValid) return block('invalid_address');
  if (!facts.hasProvider) return block('no_channel');
  // 2. Fictional data never reaches a real WhatsApp number: replies included.
  if (facts.fictional && c.channel === 'whatsapp' && !facts.allowlisted) return block('not_allowlisted');
  // 3. is `kind`, above.
  // 4. Opted out: nothing proactive, and a reply only to a message the patient wrote after opting out. The one
  // exception is the gate's own confirmation, which answers the STOP itself.
  if (facts.optedOut && !(kind === 'reply' && (facts.confirmsOptOut || newer(c.last_inbound_at, facts.optedOutAt)))) return block('opted_out');
  // 5–6: proactive only.
  if (proactive && facts.paused) return block('paused');
  if (proactive && !inSendWindow(now, profile)) return block('outside_window', nextWindowStart(now, profile));
  // 7. The assistant's cap, per conversation. Never the gate's emergency message: a long conversation still gets its 911.
  if (req.author.kind === 'assistant' && !facts.emergency && facts.assistantMessages >= AI_REPLY_LIMIT) return block('reply_cap');
  // 8–9: proactive only.
  if (proactive && dayTaken(req, facts.patientToday)) return block('daily_cap');
  if (proactive && facts.patientWeek >= WEEKLY_CAP) return block('weekly_cap');
  if (proactive && req.workflow !== undefined && facts.workflowToday >= facts.batchCap) return block('batch_cap');
  return { allowed: true, kind };
}
