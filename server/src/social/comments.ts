// A public comment in the inbox (FD-77, spec §6.9): the only handler a comment's chain runs. The assistant never runs
// on a comment and nothing is said in public until a person approves or types it: this handler turns the assistant off
// on the thread, gives it to the front office, triages it, and leaves a draft or a note. Drafts go out through FD-24's
// draft approval, the gate and the social provider's public check. Logs carry ids and key names, never the comment.

import { greetNameOf } from '../assistant/guardrails/public.js';
import { detectInbound } from '../assistant/guardrails/detect.js';
import { detectOptOutIntent } from '../assistant/optOutIntent.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import type { InboundHandler } from '../channels/inbound.js';
import { addDraft, addNote, getConversation, updateConversation } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { readablePhone } from '../lib/phone.js';
import { getPracticeProfile } from '../practice/profile.js';
import { draftPublicReply, publicReplyHits } from '../reputation/draft.js';
import { networkLabel } from './accounts.js';

const SYSTEM: Actor = { kind: 'system' };
const ASSISTANT: Actor = { kind: 'assistant' };

export const OPT_OUT_NOTE = 'Asked not to be contacted on social';
export const PRIVATE_NOTE =
  "This public comment mentions health or billing details. Don't repeat them publicly — invite a private message or a call. You can hide the comment.";
export const emergencyDraft = (phone: string): string =>
  `We're sorry you're dealing with this. If this is an emergency, please call 911. Otherwise, please call us right away at ${phone} so we can help.`;
export const privateDraft = (phone: string): string => `Thanks for reaching out. To protect your privacy, please send us a direct message or call ${phone}, and our team will help.`;

const teamId = (db: Db, key: string): number | null => (db.prepare('SELECT id FROM teams WHERE key = ?').pluck().get(key) as number | undefined) ?? null;

type Triage = 'emergency' | 'opt_out' | 'private' | 'reply';

/** The first match wins: an emergency, an opt-out sentence, health or billing details, else an ordinary comment. */
export function triageComment(deps: Pick<AppDeps, 'db'>, text: string, author: string): Triage {
  const settings = getAssistantSettings(deps.db);
  const inbound = detectInbound(text, { langs: settings.languages, humanName: humanFirstName(settings) }).map((h) => h.key);
  if (inbound.includes('emergency')) return 'emergency';
  if (detectOptOutIntent(text)) return 'opt_out';
  const publicKeys = publicReplyHits(deps, text, greetNameOf(author)).map((h) => h.key);
  if (publicKeys.some((k) => k === 'treatment' || k === 'billing')) return 'private';
  if (inbound.some((k) => k === 'prescription' || k === 'money' || k === 'complaint')) return 'private';
  return 'reply';
}

export const publicCommentHandler: InboundHandler = {
  name: 'public_comment',
  async run(deps, inbound, result, signal) {
    const db = deps.db;
    const id = result.conversation.id;
    const thread = db.prepare('SELECT account_id, author_name FROM social_threads WHERE conversation_id = ?').get(id) as { account_id: string; author_name: string } | undefined;
    const network = thread ? (db.prepare('SELECT network FROM social_accounts WHERE id = ?').pluck().get(thread.account_id) as string | undefined) : undefined;
    const front = teamId(db, 'front_office');
    if (result.created) updateConversation(db, id, { assistant: 'off', ...(front !== null ? { team_id: front } : {}) }, SYSTEM);
    else if (getConversation(db, id)?.assistant !== 'off') updateConversation(db, id, { assistant: 'off' }, SYSTEM);

    // The comment's author's display name: written with the thread by the sync, a public name on the network.
    const author = thread?.author_name ?? '';
    const phone = readablePhone(getPracticeProfile(db).phone);
    switch (triageComment(deps, inbound.body, author)) {
      case 'emergency': {
        const clinical = teamId(db, 'clinical');
        updateConversation(db, id, { priority: 'urgent', ...(clinical !== null ? { team_id: clinical } : {}) }, SYSTEM);
        addDraft(db, id, emergencyDraft(phone), ASSISTANT);
        return;
      }
      case 'opt_out':
        addNote(db, id, OPT_OUT_NOTE, SYSTEM);
        return;
      case 'private':
        updateConversation(db, id, { priority: 'high' }, SYSTEM);
        addNote(db, id, PRIVATE_NOTE, SYSTEM);
        addDraft(db, id, privateDraft(phone), ASSISTANT);
        return;
      case 'reply': {
        const where = network ? networkLabel(network) : 'social';
        const draft = await draftPublicReply(deps, { kind: 'comment', text: inbound.body, rating: null, greet_name: greetNameOf(author), where }, signal);
        if (signal.aborted) return;
        addDraft(db, id, draft.body, ASSISTANT);
        return;
      }
    }
  },
};
