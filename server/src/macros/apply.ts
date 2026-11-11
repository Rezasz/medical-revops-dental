// Applying a macro (spec §6.11): its actions run through the inbox's own staff actions with the caller as actor, all or
// none, then one `macro` event; the reply comes back filled for the person to read and send. Nothing is sent here: the
// reply goes out only when the person sends it, through the inbox's reply route and the gate.

import type { Channel, InboxItem, MacroAction, SessionUser } from '../contracts.js';
import { addEvent, getConversation } from '../conversations/core.js';
import { getCrmPatient } from '../crm/read.js';
import { getStaffMember } from '../db/agents.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { addStaffNote, assignConversation, changeLabels, setPriority, setStatus, setTeam, type InboxActor } from '../inbox/actions.js';
import { getInboxItem } from '../inbox/queries.js';
import { fillTemplate } from '../lib/template.js';
import { readablePhone } from '../lib/phone.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getMacro, MacroError } from './store.js';

/** The channels a reply can go out on: the web's `REPLY_CHANNELS` (features/inbox/model.ts), so `reply` is null where the composer has none. */
const REPLY_CHANNELS: readonly Channel[] = ['sms', 'whatsapp', 'email', 'webchat', 'social'];

export type MacroCaller = Extract<SessionUser, { kind: 'staff' }>;

/**
 * Runs the macro on the conversation. Every action is checked first (each label and team still exists; a resolve with a
 * draft waiting), then they run in order, then the `macro` event is written, all in one transaction: a refusal at any
 * point writes nothing. Refusals: `not_found` (the conversation or the macro), `macro_stale` (a label or team the macro
 * names is gone) and `pending_draft`.
 */
export function applyMacro(deps: AppDeps, conversationId: number, macroId: number, user: MacroCaller): { item: InboxItem; reply: string | null } {
  const { db } = deps;
  const actor: InboxActor = { kind: 'staff', id: user.staff_id };
  return db
    .transaction(() => {
      const macro = getMacro(db, macroId);
      const conversation = getConversation(db, conversationId);
      if (!macro || !conversation) throw new MacroError('not_found');

      for (const a of macro.actions) {
        if (a.type === 'add_label' || a.type === 'remove_label') {
          if (!db.prepare('SELECT 1 FROM labels WHERE key = ?').get(a.label)) throw new MacroError('macro_stale');
        } else if (a.type === 'set_team' && a.team !== null) {
          if (!db.prepare('SELECT 1 FROM teams WHERE key = ?').get(a.team)) throw new MacroError('macro_stale');
        } else if (a.type === 'resolve' && conversation.status !== 'resolved') {
          const draft = db.prepare("SELECT 1 FROM conversation_messages WHERE conversation_id = ? AND kind = 'draft' AND draft_state = 'pending' LIMIT 1").get(conversationId);
          if (draft) throw new MacroError('pending_draft');
        }
      }

      for (const a of macro.actions) run(db, conversationId, actor, user.staff_id, a);
      addEvent(db, conversationId, 'macro', { macro_id: macro.id }, actor);

      const item = getInboxItem(db, conversationId);
      if (!item) throw new MacroError('not_found');
      const takesReply = conversation.kind === 'patient' && conversation.channel !== null && REPLY_CHANNELS.includes(conversation.channel);
      if (!takesReply || macro.body === '') return { item, reply: null };

      const profile = getPracticeProfile(db, deps.log);
      const patient = conversation.patient_id !== null ? getCrmPatient(db, conversation.patient_id) : null;
      const reply = fillTemplate(macro.body, {
        first_name: patient?.first_name ?? '',
        practice_name: profile.name,
        practice_phone: readablePhone(profile.phone),
        human_name: humanFirstName(getAssistantSettings(db)),
        my_first_name: getStaffMember(db, user.staff_id)?.first_name ?? '',
      });
      return { item, reply: reply === '' ? null : reply };
    })
    .immediate();
}

function run(db: Db, id: number, actor: InboxActor, staffId: number, a: MacroAction): void {
  switch (a.type) {
    case 'add_label':
      changeLabels(db, id, actor, { add: [a.label] });
      return;
    case 'remove_label':
      changeLabels(db, id, actor, { remove: [a.label] });
      return;
    case 'set_team':
      setTeam(db, id, actor, a.team);
      return;
    case 'assign_to_me':
      assignConversation(db, id, actor, staffId);
      return;
    case 'set_priority':
      setPriority(db, id, actor, a.priority);
      return;
    case 'add_note':
      addStaffNote(db, id, actor, a.body);
      return;
    case 'resolve':
      setStatus(db, id, actor, { status: 'resolved' });
      return;
  }
}
