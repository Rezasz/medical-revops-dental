// hold_slot (FD-69): on website chat, email or a form thread, the assistant holds a time find_slots offered for the
// person's mobile number, and the number confirms it with YES. Only `other` channels (a text or a call is already on
// a phone, and books there), any tier: the person is not verified, the number they give is, by its YES. Only types in
// ONLINE_BOOKABLE; the self-bookable toggle governs the public page, not chat. A dry run checks and holds nothing.

import { z } from 'zod';
import type { ActionDef } from '../actions/catalog.js';
import { ALLOW } from '../actions/identity.js';
import { actionErrorOf } from '../actions/pms.js';
import { slotKey, verifySlot, whenLabel } from '../actions/slots.js';
import { fail, invalidSlotId } from '../actions/texts.js';
import type { ActionResult } from '../contracts.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { realNowMs } from '../lib/clock.js';
import { createHold, holdCheck, type HeldSlot, type HoldFailure } from './holds.js';
import { BirthDate, MobilePhone, PersonName, usMobile } from './person.js';
import { bookingText } from './texts.js';
import { isOnlineBookable } from './types.js';

const NOT_ONLINE = "This visit is booked by the front office, not online. Don't hold it; offer a call from the front office.";
const LIMITED = "No more times can be held for this number right now. Don't try again; offer a call from the front office.";

const refuse = (hint: string): ActionResult<never> => ({ ok: false, error: 'not_allowed', hint });
const action = <I extends z.ZodObject>(def: ActionDef<I>): ActionDef<I> => def;

/** A hold refused, as the model reads it: a limit asks for a call; a time taken since it was offered is a conflict. */
function refused(code: HoldFailure): ActionResult<never> {
  if (code === 'limit') return refuse(LIMITED);
  if (code === 'slot_taken') return fail('conflict');
  return fail(actionErrorOf(code));
}

export const holdSlot = action({
  name: 'hold_slot',
  kind: 'write',
  description:
    'Hold a time find_slots offered (by its slot_id) for 10 minutes, for the person on this chat or email: their first and last name, date of birth and US mobile number. The number gets a text to confirm with YES.',
  input: z.strictObject({
    slot_id: z.string().min(1).max(1024),
    first_name: PersonName,
    last_name: PersonName,
    date_of_birth: BirthDate,
    phone: MobilePhone,
    lang: z.enum(['en', 'es']).optional(),
  }),
  allowed: ALLOW.other,
  async run(ctx, input) {
    const signing = slotKey(parseSettingsKey(ctx.deps.env.SETTINGS_KEY));
    const s = verifySlot(signing, input.slot_id, ctx.conversation.id, realNowMs());
    if (!s) return verifySlot(signing, input.slot_id, ctx.conversation.id, 0) ? fail('expired') : invalidSlotId();
    if (!isOnlineBookable(s.type)) return refuse(NOT_ONLINE);
    const phone = usMobile(input.phone) as string;
    const slot: HeldSlot = { type: s.type, date: s.date, start: s.start, end: s.end, provider_id: s.provider_id };
    const lang = input.lang ?? ctx.lang ?? 'en';
    const say = bookingText('HELD', lang, { when: whenLabel(slot, lang) });
    if (ctx.dryRun) {
      const checked = await holdCheck(ctx.deps, { slot, phone }, ctx.signal);
      return checked.ok ? { ok: true, value: { held: { label: whenLabel(slot, lang) }, dry_run: true }, say } : refused(checked.code);
    }
    const made = await createHold(ctx.deps, {
      slot,
      person: { first_name: input.first_name, last_name: input.last_name, date_of_birth: input.date_of_birth, phone },
      source: 'chat',
      origin_conversation_id: ctx.conversation.id,
      lang,
    });
    if (!made.ok) return refused(made.code);
    return { ok: true, value: { held: { label: whenLabel(slot, lang), expires_at: made.hold.expires_at } }, say };
  },
});
