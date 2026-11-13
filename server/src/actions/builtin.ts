// Built-in actions (spec §6.6): what the assistant does on the conversation itself — a private note, a label, a
// priority, a hand-off to a team — plus the two identity actions, verify_identity and text_number_on_file. Every write
// goes through FD-14's conversation core as the caller's actor; dry-run checks the same things and writes nothing.

import { z } from 'zod';
import { PRACTICE_TIME_ZONE, PRIORITIES, type Priority } from '../contracts.js';
import { addEvent, addLabel, addNote, getConversation, updateConversation } from '../conversations/core.js';
import { hasOpenEmergency } from '../conversations/promises.js';
import type { Actor } from '../conversations/types.js';
import { findCrmPatientsByAddress } from '../crm/read.js';
import { conversationFor, sendThroughGate } from '../gate/gate.js';
import { LocalDate } from '../integrations/contracts/pms.js';
import { normalisePhone } from '../lib/phone.js';
import { localParts } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import type { ActionContext, ActionDef } from './catalog.js';
import { ALLOW, verifyIdentity } from './identity.js';
import { fail, invalid, TEXT_ON_FILE_SAY, textOnFile } from './texts.js';

const ASSISTANT: Actor = { kind: 'assistant' };
// The answer's shape is each action's own; the catalog reads it as unknown.
const action = <I extends z.ZodObject>(def: ActionDef<I>): ActionDef<I> => def;
const Key = z.string().min(1).max(64);
const Name = z.string().trim().min(1).max(100);

const teamIdOf = (ctx: ActionContext, key: string): number | undefined =>
  ctx.deps.db.prepare('SELECT id FROM teams WHERE key = ?').pluck().get(key) as number | undefined;
// The more urgent of two priorities, by their order in PRIORITIES (most urgent first).
const moreUrgent = (a: Priority, b: Priority): Priority => (PRIORITIES.indexOf(a) <= PRIORITIES.indexOf(b) ? a : b);
const labelExists = (ctx: ActionContext, key: string): boolean => ctx.deps.db.prepare('SELECT 1 FROM labels WHERE key = ?').get(key) !== undefined;

export const ADD_NOTE = action({
  name: 'add_note',
  kind: 'write',
  description: 'Add a private note to this conversation for the practice team. The patient never sees it.',
  input: z.strictObject({ body: z.string().trim().min(1).max(2000) }),
  allowed: ALLOW.any,
  async run(ctx, input) {
    if (ctx.dryRun) return { ok: true, value: { note_id: null, dry_run: true } };
    const note = addNote(ctx.deps.db, ctx.conversation.id, input.body, ctx.actor);
    return { ok: true, value: { note_id: note.id } };
  },
});

export const ADD_LABEL = action({
  name: 'add_label',
  kind: 'write',
  description: "Put one of the practice's existing labels on this conversation, by its key.",
  input: z.strictObject({ label: Key }),
  allowed: ALLOW.any,
  async run(ctx, input) {
    if (!labelExists(ctx, input.label)) return invalid(['label']);
    if (ctx.dryRun) return { ok: true, value: { label: input.label, dry_run: true } };
    addLabel(ctx.deps.db, ctx.conversation.id, input.label, ctx.actor);
    return { ok: true, value: { label: input.label } };
  },
});

export const SET_PRIORITY = action({
  name: 'set_priority',
  kind: 'write',
  description: "Set this conversation's priority: urgent, high, normal or low.",
  input: z.strictObject({ priority: z.enum(PRIORITIES) }),
  allowed: ALLOW.any,
  async run(ctx, input) {
    if (ctx.dryRun) return { ok: true, value: { priority: input.priority, dry_run: true } };
    const { db } = ctx.deps;
    // An unanswered emergency is never lowered (it would leave the urgent sort), whoever asks; raising is written.
    const priority = db
      .transaction((): Priority => {
        const row = getConversation(db, ctx.conversation.id) ?? ctx.conversation;
        const next = hasOpenEmergency(db, row, ctx.now) ? moreUrgent(row.priority, input.priority) : input.priority;
        if (next !== row.priority) updateConversation(db, row.id, { priority: next }, ctx.actor);
        return next;
      })
      .immediate();
    return { ok: true, value: { priority } };
  },
});

export const HAND_OFF = action({
  name: 'hand_off',
  kind: 'write',
  description: 'Hand this conversation to a team of the practice (by its key), with a short summary for them and, if needed, a priority.',
  input: z.strictObject({ team: Key, summary: z.string().trim().min(1).max(1000), priority: z.enum(PRIORITIES).optional() }),
  allowed: ALLOW.any,
  async run(ctx, input) {
    const teamId = teamIdOf(ctx, input.team);
    if (teamId === undefined) return invalid(['team']);
    if (ctx.dryRun) return { ok: true, value: { handed_off: { team: input.team }, dry_run: true } };
    const { db } = ctx.deps;
    // One transaction: the team, the priority, the summary and the event land together or not at all.
    db.transaction(() => {
      // An unanswered emergency stays on its team and at least as urgent; the summary then names the team it was meant for.
      const row = getConversation(db, ctx.conversation.id) ?? ctx.conversation;
      const held = hasOpenEmergency(db, row, ctx.now);
      const priority = held ? (input.priority ? moreUrgent(row.priority, input.priority) : undefined) : input.priority;
      updateConversation(db, ctx.conversation.id, { ...(held ? {} : { team_id: teamId }), ...(priority ? { priority } : {}) }, ctx.actor);
      const teamName = db.prepare('SELECT name FROM teams WHERE id = ?').pluck().get(teamId) as string;
      addNote(db, ctx.conversation.id, held && row.team_id !== teamId ? `For ${teamName}: ${input.summary}` : input.summary, ctx.actor);
      addEvent(db, ctx.conversation.id, 'handoff', { team: input.team, via: ctx.via }, ctx.actor);
    }).immediate();
    return { ok: true, value: { handed_off: { team: input.team } } };
  },
});

export const VERIFY_IDENTITY = action({
  name: 'verify_identity',
  kind: 'read',
  description:
    "Check who is writing from this number: the first name (or last name) and date of birth (YYYY-MM-DD) they give. Needed before acting on a shared family number; a records request needs the last name and date of birth. On a phone call, always ask the last name and date of birth (and the first name too on a shared family number).",
  input: z.strictObject({ first_name: Name.optional(), last_name: Name.optional(), date_of_birth: LocalDate }),
  allowed: ALLOW.phoneKnown,
  async run(ctx, input) {
    if (input.first_name === undefined && input.last_name === undefined) return invalid(['first_name', 'last_name']);
    const checked = verifyIdentity(ctx.deps, ctx.conversation.id, input, { dryRun: ctx.dryRun, conversation: ctx.conversation });
    if (checked.ok) return { ok: true, value: { verified: true } };
    // A wrong answer is not an error: the model may ask again. It never says which field was wrong.
    if (checked.error === 'no_match') return { ok: true, value: { verified: false } };
    return fail(checked.error);
  },
});

// Ten bare digits are a US number; anything else must already be E.164.
const PhoneInput = z.string().regex(/^(\+[1-9]\d{6,14}|\d{10})$/);

export const TEXT_NUMBER_ON_FILE = action({
  name: 'text_number_on_file',
  kind: 'write',
  description:
    "For an existing patient's visits, records or balance asked about on email, chat, social or a form: text the phone number they give, if it is on file. The answer is the same whether or not it is; say it as given.",
  input: z.strictObject({ phone: PhoneInput }),
  allowed: ALLOW.other,
  async run(ctx, input) {
    // One answer whatever happens below, so it never tells whether the number is on file.
    const same = { ok: true as const, value: {}, say: TEXT_ON_FILE_SAY };
    const phone = normalisePhone(input.phone);
    if (phone === null || ctx.dryRun) return same;
    const { db } = ctx.deps;
    if (findCrmPatientsByAddress(db, 'sms', phone).length === 0) return same;
    try {
      const thread = conversationFor(ctx.deps, { channel: 'sms', address: phone }, ASSISTANT).conversation;
      const day = localParts(ctx.now, PRACTICE_TIME_ZONE).date;
      // At most once per number per practice day: the gate answers a repeated client_ref with its first decision.
      await sendThroughGate(ctx.deps, {
        conversationId: thread.id,
        content: { body: textOnFile(getPracticeProfile(db, ctx.deps.log).name) },
        author: ASSISTANT,
        kind: 'proactive',
        client_ref: `text_on_file:${thread.id}:${day}`,
      });
    } catch (err) {
      // noqa: BLE001 — a send that throws must not change the answer; the class is logged, never the number.
      ctx.deps.log.warn({ action: 'text_number_on_file', err_class: err instanceof Error ? err.name : typeof err }, 'action send failed');
    }
    return same;
  },
});
