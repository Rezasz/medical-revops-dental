import { describe, expect, it } from 'vitest';
import type { OutreachPriority, PracticeProfile } from '../contracts.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { AI_REPLY_LIMIT, decide, effectiveKind, type GateFacts, type RuleConversation, type RuleRequest } from './rules.js';

const phx = (date: string, time: string): Date => new Date(`${date}T${time}:00-07:00`);
const PROFILE: PracticeProfile = structuredClone(DEFAULT_PRACTICE_PROFILE);
const HOUR = 3_600_000;

// Tuesday 2026-11-10, 10:00 in Phoenix: inside the send window.
const NOW = phx('2026-11-10', '10:00');
const SUNDAY = phx('2026-11-15', '12:00');
const iso = (d: Date): string => d.toISOString();
const ago = (ms: number): string => iso(new Date(NOW.getTime() - ms));

/** A patient's SMS thread the patient wrote to an hour ago, and facts under which every rule passes. */
function passing(o: Partial<GateFacts> = {}, c: Partial<RuleConversation> = {}): GateFacts {
  return {
    conversation: { kind: 'patient', channel: 'sms', address: '+16025550142', last_inbound_at: ago(HOUR), last_outbound_at: null, ...c },
    addressValid: true,
    hasProvider: true,
    fictional: true,
    allowlisted: false,
    optedOut: false,
    optedOutAt: null,
    confirmsOptOut: false,
    emergency: false,
    web_request: 'none',
    lastPersonOutboundAt: null,
    lastPersonOrAssistantOutboundAt: null,
    paused: false,
    assistantMessages: 0,
    patientToday: [],
    patientWeek: 0,
    workflowToday: 0,
    batchCap: 50,
    call: null,
    voiceProvider: null,
    smsOptedOut: false,
    smsProvider: null,
    ...o,
  };
}

const workflow = (priority: OutreachPriority, key = 'recall'): RuleRequest => ({ kind: 'proactive', author: { kind: 'workflow', key }, workflow: { key, priority } });
const reason = (req: RuleRequest, facts: GateFacts, now = NOW): string => {
  const v = decide(req, facts, now, PROFILE);
  return v.allowed ? `allowed:${v.kind}` : v.reason;
};

describe('the gate rules', () => {
  it('a valid web request skips rules 3, 5, 6, 8 and 9 and keeps 1, 2, 4 and 7', () => {
    // FD-69 (D6): the system's text after hours, while paused, past every cap, after a practice message to nobody's reply.
    const system: RuleRequest = { kind: 'proactive', author: { kind: 'system' } };
    const assistant: RuleRequest = { kind: 'proactive', author: { kind: 'assistant' } };
    const everything = { paused: true, patientToday: ['recall'] as OutreachPriority[], patientWeek: 3, workflowToday: 50 };
    const stale = { last_inbound_at: null, last_outbound_at: ago(HOUR) };
    expect(reason(system, passing(everything, stale), SUNDAY)).toBe('paused');
    expect(reason(system, passing({ ...everything, web_request: 'valid' }, stale), SUNDAY)).toBe('allowed:reply');
    expect(reason(assistant, passing({ ...everything, web_request: 'valid' }, stale), SUNDAY)).toBe('allowed:reply');
    // 1: the address and the channel.
    expect(reason(system, passing({ web_request: 'valid', addressValid: false }, stale), SUNDAY)).toBe('invalid_address');
    expect(reason(system, passing({ web_request: 'valid', hasProvider: false }, stale), SUNDAY)).toBe('no_channel');
    // 2: fictional data on WhatsApp.
    expect(reason(system, passing({ web_request: 'valid' }, { ...stale, channel: 'whatsapp' }), SUNDAY)).toBe('not_allowlisted');
    // 4: an opt-out, as for any reply: only a message the patient wrote after opting out is answered.
    expect(reason(system, passing({ web_request: 'valid', optedOut: true, optedOutAt: ago(2 * HOUR) }, stale), SUNDAY)).toBe('opted_out');
    expect(reason(system, passing({ web_request: 'valid', optedOut: true, optedOutAt: ago(2 * HOUR) }, { last_inbound_at: ago(HOUR) }), SUNDAY)).toBe('allowed:reply');
    // 7: the assistant's cap, at 20.
    expect(reason(assistant, passing({ web_request: 'valid', assistantMessages: 20 }, stale), SUNDAY)).toBe('reply_cap');
    expect(reason(system, passing({ web_request: 'valid', assistantMessages: 20 }, stale), SUNDAY)).toBe('allowed:reply');
  });

  it('rules run in order and the first failure is the reason', () => {
    // An assistant message that is also a workflow's, so every rule applies, on a WhatsApp thread.
    const req: RuleRequest = { kind: 'proactive', author: { kind: 'assistant' }, workflow: { key: 'recall', priority: 'recall' } };
    const wa = { channel: 'whatsapp' as const };
    const failing: GateFacts = passing(
      {
        addressValid: false,
        hasProvider: false,
        allowlisted: false,
        optedOut: true,
        paused: true,
        assistantMessages: AI_REPLY_LIMIT,
        patientToday: ['balance'],
        patientWeek: 3,
        workflowToday: 50,
      },
      wa,
    );
    const steps: [string, Partial<GateFacts>, Date][] = [
      ['invalid_address', {}, SUNDAY],
      ['no_channel', { addressValid: true }, SUNDAY],
      ['not_allowlisted', { hasProvider: true }, SUNDAY],
      ['opted_out', { allowlisted: true }, SUNDAY],
      ['paused', { optedOut: false }, SUNDAY],
      ['outside_window', { paused: false }, SUNDAY],
      ['reply_cap', {}, NOW],
      ['daily_cap', { assistantMessages: AI_REPLY_LIMIT - 1 }, NOW],
      ['weekly_cap', { patientToday: [] }, NOW],
      ['batch_cap', { patientWeek: 2 }, NOW],
      ['allowed:proactive', { workflowToday: 49 }, NOW],
    ];
    let facts = failing;
    for (const [expected, fix, now] of steps) {
      facts = { ...facts, ...fix };
      expect(reason(req, facts, now), expected).toBe(expected);
    }

    // An operations item, or a thread with no address, is not a patient thread with a valid address.
    expect(reason(req, passing({}, { kind: 'operations', channel: null, address: null }))).toBe('invalid_address');
    // The window's block says when it opens again; other blocks have no time.
    const outside = decide(workflow('recall'), passing(), SUNDAY, PROFILE);
    expect(outside).toEqual({ allowed: false, kind: 'proactive', reason: 'outside_window', next_window_at: phx('2026-11-16', '08:00') });
    expect(decide(workflow('recall'), passing({ paused: true }), NOW, PROFILE)).toEqual({ allowed: false, kind: 'proactive', reason: 'paused', next_window_at: null });

    // A reply honoured as one skips rules 4–6 and 8–9, never 1, 2 and 7.
    const reply: RuleRequest = { kind: 'reply', author: { kind: 'assistant' } };
    // (Opted out two hours ago; the patient wrote again an hour ago.)
    const loose = passing({ optedOut: true, optedOutAt: ago(2 * HOUR), paused: true, patientToday: ['recall'], patientWeek: 3, workflowToday: 50 });
    expect(reason(reply, loose)).toBe('allowed:reply');
    // On a Sunday too: the patient wrote an hour before.
    expect(reason(reply, { ...loose, conversation: { ...loose.conversation, last_inbound_at: iso(new Date(SUNDAY.getTime() - HOUR)) } }, SUNDAY)).toBe('allowed:reply');
    expect(reason(reply, { ...loose, hasProvider: false })).toBe('no_channel');
    expect(reason(reply, passing({}, wa))).toBe('not_allowlisted');
    expect(reason(reply, passing({ allowlisted: true }, wa))).toBe('allowed:reply');
    expect(reason(reply, passing({ assistantMessages: AI_REPLY_LIMIT }))).toBe('reply_cap');
    expect(reason(reply, passing({ assistantMessages: AI_REPLY_LIMIT - 1 }))).toBe('allowed:reply');
    // The reply cap is the assistant's: staff and the system are never capped by it.
    expect(reason({ kind: 'reply', author: { kind: 'staff', id: 7 } }, passing({ assistantMessages: 99 }))).toBe('allowed:reply');
    expect(reason({ kind: 'reply', author: { kind: 'system' } }, passing({ assistantMessages: 99 }))).toBe('allowed:reply');
    // Outside fictional mode the allowlist does not apply (the only mode in this build is fictional).
    expect(reason(reply, passing({ fictional: false }, wa))).toBe('allowed:reply');
    // SMS and email are never held to the WhatsApp allowlist.
    expect(reason(reply, passing({}, { channel: 'email', address: 'wren.halloway@example.com' }))).toBe('allowed:reply');

    // Caps at their boundary: a batch cap of 2 is the third send; no workflow, no batch cap.
    expect(reason(workflow('recall'), passing({ batchCap: 2, workflowToday: 1 }))).toBe('allowed:proactive');
    expect(reason(workflow('recall'), passing({ batchCap: 2, workflowToday: 2 }))).toBe('batch_cap');
    expect(reason({ kind: 'proactive', author: { kind: 'staff', id: 7 } }, passing({ workflowToday: 500 }))).toBe('allowed:proactive');
    expect(reason(workflow('recall'), passing({ patientWeek: 2 }))).toBe('allowed:proactive');
    expect(reason(workflow('recall'), passing({ patientWeek: 3 }))).toBe('weekly_cap');
    expect(reason({ kind: 'proactive', author: { kind: 'staff', id: 7 } }, passing({ patientToday: [null] }))).toBe('daily_cap');
  });

  it('a reply older than 24 hours, or with an outbound after it, is proactive', () => {
    const c = (last_inbound_at: string | null, last_outbound_at: string | null): RuleConversation => ({
      kind: 'patient',
      channel: 'sms',
      address: '+16025550142',
      last_inbound_at,
      last_outbound_at,
    });
    expect(effectiveKind('reply', c(ago(HOUR), null), NOW)).toBe('reply');
    expect(effectiveKind('reply', c(ago(24 * HOUR), null), NOW)).toBe('reply');
    expect(effectiveKind('reply', c(ago(24 * HOUR + 1), null), NOW)).toBe('proactive');
    // The practice's last sent message must be older than the patient's: same instant or later is no new message.
    expect(effectiveKind('reply', c(ago(HOUR), ago(2 * HOUR)), NOW)).toBe('reply');
    expect(effectiveKind('reply', c(ago(HOUR), ago(HOUR)), NOW)).toBe('proactive');
    expect(effectiveKind('reply', c(ago(HOUR), ago(HOUR - 1)), NOW)).toBe('proactive');
    // Nothing from the patient: nothing to reply to.
    expect(effectiveKind('reply', c(null, null), NOW)).toBe('proactive');
    expect(effectiveKind('proactive', c(ago(HOUR), null), NOW)).toBe('proactive');

    // Treated as proactive, the "reply" meets the proactive rules.
    const stale = passing({ paused: true }, { last_inbound_at: ago(25 * HOUR) });
    expect(decide({ kind: 'reply', author: { kind: 'staff', id: 7 } }, stale, NOW, PROFILE)).toEqual({
      allowed: false,
      kind: 'proactive',
      reason: 'paused',
      next_window_at: null,
    });
    const answered = passing({ optedOut: true, lastPersonOrAssistantOutboundAt: ago(HOUR) }, { last_inbound_at: ago(2 * HOUR), last_outbound_at: ago(HOUR) });
    expect(reason({ kind: 'reply', author: { kind: 'assistant' } }, answered)).toBe('opted_out');
  });

  it('an opted-out address gets a reply only to a message written after the opt-out', () => {
    const reply: RuleRequest = { kind: 'reply', author: { kind: 'assistant' } };
    const out = (optedOutAt: string | null, o: Partial<GateFacts> = {}): GateFacts => passing({ optedOut: true, optedOutAt, ...o });
    // The patient's STOP is their latest message: the opt-out is no older than it, so nothing answers it.
    expect(reason(reply, out(ago(HOUR)))).toBe('opted_out');
    expect(reason(reply, out(ago(HOUR - 1)))).toBe('opted_out');
    // Opted out with no time known: closed.
    expect(reason(reply, out(null))).toBe('opted_out');
    // The patient wrote after opting out: that message is answered.
    expect(reason(reply, out(ago(HOUR + 1)))).toBe('allowed:reply');
    // Staff and the system meet the same rule.
    expect(reason({ kind: 'reply', author: { kind: 'staff', id: 7 } }, out(ago(HOUR)))).toBe('opted_out');
    expect(reason({ kind: 'reply', author: { kind: 'system' } }, out(ago(HOUR)))).toBe('opted_out');
    // The one exception, the gate's own opt-out confirmation: it answers the STOP itself, and only as a reply.
    expect(reason({ kind: 'reply', author: { kind: 'system' } }, out(ago(HOUR), { confirmsOptOut: true }))).toBe('allowed:reply');
    expect(reason({ kind: 'reply', author: { kind: 'system' } }, out(ago(HOUR), { confirmsOptOut: true }), new Date(NOW.getTime() + 24 * HOUR))).toBe('opted_out');
    // Not opted out: nothing changes.
    expect(reason(reply, passing({ optedOutAt: null }))).toBe('allowed:reply');
    // The STOP that also named an emergency: the assistant's 911 goes first, then the opt-out is recorded, then the
    // gate's confirmation. The 911 does not answer the STOP for the system, so the confirmation is still its reply.
    const stop = ago(HOUR);
    const after = (ms: number): string => iso(new Date(Date.parse(stop) + ms));
    const afterEmergency = (o: Partial<GateFacts> = {}): GateFacts =>
      passing({ optedOut: true, optedOutAt: after(3), lastPersonOutboundAt: null, ...o }, { last_inbound_at: stop, last_outbound_at: after(2) });
    const system: RuleRequest = { kind: 'reply', author: { kind: 'system' } };
    expect(reason(system, afterEmergency({ confirmsOptOut: true }))).toBe('allowed:reply');
    expect(reason(system, afterEmergency({ confirmsOptOut: false }))).toBe('opted_out');
    expect(reason(system, afterEmergency({ confirmsOptOut: true }), new Date(NOW.getTime() + 24 * HOUR))).toBe('opted_out');
  });

  it("a person's or the system's reply is answered only by a person's message; the assistant's, the system's and a workflow's do not count", () => {
    const staff: RuleRequest = { kind: 'reply', author: { kind: 'staff', id: 7 } };
    const system: RuleRequest = { kind: 'reply', author: { kind: 'system' } };
    const phone: RuleRequest = { kind: 'reply', author: { kind: 'business_phone' } };
    const assistant: RuleRequest = { kind: 'reply', author: { kind: 'assistant' } };
    const before = (now: Date, ms: number): string => iso(new Date(now.getTime() - ms));
    // The patient wrote 2 h ago; the assistant's automated message (its holding message, a card's) reached them 1 h ago.
    // No person has written since.
    const automated = (now: Date, o: Partial<GateFacts> = {}): GateFacts =>
      passing(
        { lastPersonOutboundAt: null, lastPersonOrAssistantOutboundAt: before(now, HOUR), ...o },
        { last_inbound_at: before(now, 2 * HOUR), last_outbound_at: before(now, HOUR) },
      );
    expect(reason(staff, automated(NOW))).toBe('allowed:reply');
    expect(reason(system, automated(NOW))).toBe('allowed:reply');
    expect(reason(phone, automated(NOW))).toBe('allowed:reply');
    expect(reason(assistant, automated(NOW))).toBe('allowed:proactive');
    // As a reply, the staff answer skips the pause, the window and the day the reminder took; the assistant's does not.
    const held = automated(SUNDAY, { paused: true, patientToday: ['recall'] });
    expect(reason(staff, held, SUNDAY)).toBe('allowed:reply');
    expect(reason(assistant, held, SUNDAY)).toBe('paused');
    // A person already answered after the patient wrote: a second staff message is proactive.
    expect(reason(staff, automated(NOW, { lastPersonOutboundAt: ago(HOUR) }))).toBe('allowed:proactive');
    // A person's message older than the patient's does not answer it.
    expect(reason(staff, automated(NOW, { lastPersonOutboundAt: ago(3 * HOUR) }))).toBe('allowed:reply');
    // The 24 h reply window still holds.
    expect(reason(staff, passing({ lastPersonOutboundAt: null }, { last_inbound_at: ago(24 * HOUR + 1), last_outbound_at: null }))).toBe('allowed:proactive');
  });

  it("an assistant reply is answered only by a person's or the assistant's message", () => {
    const assistant: RuleRequest = { kind: 'reply', author: { kind: 'assistant' } };
    // The patient wrote 2 h ago, and a practice message reached them 1 h ago: who wrote it decides.
    const after = (o: Partial<GateFacts>): GateFacts => passing(o, { last_inbound_at: ago(2 * HOUR), last_outbound_at: ago(HOUR) });
    // A workflow's message (a waitlist offer) or the system's (an opt-in confirmation): no person and no assistant wrote
    // since, so the assistant's answer is still a reply.
    const automatic = after({ lastPersonOutboundAt: null, lastPersonOrAssistantOutboundAt: null });
    expect(reason(assistant, automatic)).toBe('allowed:reply');
    // As a reply it skips the window and the day the offer took.
    expect(reason(assistant, { ...automatic, patientToday: ['waitlist_offer'], conversation: { ...automatic.conversation, last_inbound_at: iso(new Date(SUNDAY.getTime() - 2 * HOUR)), last_outbound_at: iso(new Date(SUNDAY.getTime() - HOUR)) } }, SUNDAY)).toBe(
      'allowed:reply',
    );
    // A staff message after the patient's: the assistant's is proactive.
    expect(reason(assistant, after({ lastPersonOutboundAt: ago(HOUR), lastPersonOrAssistantOutboundAt: ago(HOUR) }))).toBe('allowed:proactive');
    // So is one after its own earlier answer.
    expect(reason(assistant, after({ lastPersonOutboundAt: null, lastPersonOrAssistantOutboundAt: ago(HOUR) }))).toBe('allowed:proactive');
    // An answer older than the patient's message does not answer it; the 24 h window still holds.
    expect(reason(assistant, after({ lastPersonOutboundAt: null, lastPersonOrAssistantOutboundAt: ago(3 * HOUR) }))).toBe('allowed:reply');
    expect(reason(assistant, passing({}, { last_inbound_at: ago(24 * HOUR + 1), last_outbound_at: null }))).toBe('allowed:proactive');

    // People's and the system's sends keep their rule: only a person's message answers for them, not the assistant's.
    const assistantAnswered = after({ lastPersonOutboundAt: null, lastPersonOrAssistantOutboundAt: ago(HOUR) });
    expect(reason({ kind: 'reply', author: { kind: 'staff', id: 7 } }, assistantAnswered)).toBe('allowed:reply');
    expect(reason({ kind: 'reply', author: { kind: 'system' } }, assistantAnswered)).toBe('allowed:reply');
  });

  it("the gate's emergency message is a reply whatever came after the patient's message, within 24 hours, and is never capped", () => {
    const assistant: RuleRequest = { kind: 'reply', author: { kind: 'assistant' } };
    // On a Sunday, a staff message and the assistant's 20 messages after the patient's message, an hour ago.
    const crowded = (o: Partial<GateFacts> = {}, c: Partial<RuleConversation> = {}): GateFacts =>
      passing(
        { lastPersonOutboundAt: iso(new Date(SUNDAY.getTime() - 30 * 60_000)), lastPersonOrAssistantOutboundAt: iso(new Date(SUNDAY.getTime() - 30 * 60_000)), assistantMessages: AI_REPLY_LIMIT, ...o },
        { last_inbound_at: iso(new Date(SUNDAY.getTime() - HOUR)), last_outbound_at: iso(new Date(SUNDAY.getTime() - 30 * 60_000)), ...c },
      );
    // An assistant reply there is proactive (a person answered), so the window holds it; the emergency message goes.
    expect(reason(assistant, crowded(), SUNDAY)).toBe('outside_window');
    expect(reason(assistant, crowded({ emergency: true }), SUNDAY)).toBe('allowed:reply');
    // With nothing after the patient's message, the reply is capped; the emergency message is not.
    const quiet = { lastPersonOutboundAt: null, lastPersonOrAssistantOutboundAt: null };
    const answered = { last_outbound_at: iso(new Date(SUNDAY.getTime() - 2 * HOUR)) };
    expect(reason(assistant, crowded(quiet, answered), SUNDAY)).toBe('reply_cap');
    expect(reason(assistant, crowded({ ...quiet, emergency: true }, answered), SUNDAY)).toBe('allowed:reply');
    // Older than 24 hours it is proactive, and the proactive rules apply as to any message.
    const stale = { last_inbound_at: iso(new Date(SUNDAY.getTime() - 25 * HOUR)) };
    expect(decide(assistant, crowded({ emergency: true }, stale), SUNDAY, PROFILE)).toEqual({ allowed: false, kind: 'proactive', reason: 'outside_window', next_window_at: phx('2026-11-16', '08:00') });
    expect(reason(assistant, crowded({ emergency: true, paused: true }, stale), SUNDAY)).toBe('paused');
    // Rules 1, 2 and 4 hold.
    expect(reason(assistant, crowded({ emergency: true, addressValid: false }), SUNDAY)).toBe('invalid_address');
    expect(reason(assistant, crowded({ emergency: true }, { channel: 'whatsapp' }), SUNDAY)).toBe('not_allowlisted');
    expect(reason(assistant, crowded({ emergency: true, optedOut: true, optedOutAt: iso(new Date(SUNDAY.getTime() - 50 * 60_000)) }), SUNDAY)).toBe('opted_out');
    expect(reason(assistant, crowded({ emergency: true, optedOut: true, optedOutAt: iso(new Date(SUNDAY.getTime() - 2 * HOUR)) }), SUNDAY)).toBe('allowed:reply');
  });

  it("a waitlist offer may take a lower priority's day, never a fourth message in a week", () => {
    const offer = workflow('waitlist_offer', 'waitlist');
    expect(reason(offer, passing({ patientToday: ['recall'], patientWeek: 1 }))).toBe('allowed:proactive');
    expect(reason(offer, passing({ patientToday: ['review'], patientWeek: 2 }))).toBe('allowed:proactive');
    // Never a fourth message in the week.
    expect(reason(offer, passing({ patientToday: ['recall'], patientWeek: 3 }))).toBe('weekly_cap');
    // A day an offer already has, or one already taken over, stays as it is.
    expect(reason(offer, passing({ patientToday: ['waitlist_offer'], patientWeek: 1 }))).toBe('daily_cap');
    expect(reason(offer, passing({ patientToday: ['recall', 'waitlist_offer'], patientWeek: 2 }))).toBe('daily_cap');
    // A staff member's own proactive message has no workflow priority: the offer does not take its day.
    expect(reason(offer, passing({ patientToday: [null], patientWeek: 1 }))).toBe('daily_cap');
    // Only an offer takes a day: otherwise the first send of the day keeps it, whatever the priorities.
    expect(reason(workflow('treatment', 'treatment'), passing({ patientToday: ['recall'], patientWeek: 1 }))).toBe('daily_cap');
    expect(reason(workflow('speed_to_lead', 'speed_to_lead'), passing({ patientToday: ['review'], patientWeek: 1 }))).toBe('daily_cap');
    expect(reason(workflow('recall'), passing({ patientToday: ['balance'], patientWeek: 1 }))).toBe('daily_cap');
  });
});

// FD-64: the voice rule. A send on a voice thread is a reply into the live agent call, or with no call a dial.
describe('the voice rule', () => {
  const VOICE = { channel: 'voice' as const };
  /** A live agent call from a number on the demo allowlist, so rule 2 (replies included) lets the agent speak. */
  const LIVE = { call: { agent: true }, allowlisted: true };
  /** FD-63's provider: fictional numbers, dialled without the allowlist. */
  const MOCK = { voiceProvider: 'mock_voice' };
  const assistant: RuleRequest = { kind: 'reply', author: { kind: 'assistant' } };
  const system: RuleRequest = { kind: 'reply', author: { kind: 'system' } };
  const staff: RuleRequest = { kind: 'reply', author: { kind: 'staff', id: 3 } };
  const dial = (key = 'recall'): RuleRequest => ({ kind: 'proactive', author: { kind: 'workflow', key }, workflow: { key, priority: 'recall' } });

  it('only the assistant or the system speaks into a live agent call', () => {
    expect(reason(assistant, passing(LIVE, VOICE))).toBe('allowed:reply');
    expect(reason(system, passing(LIVE, VOICE))).toBe('allowed:reply');
    // Staff never speak through the agent; nor does a workflow, the business phone or the owner.
    for (const author of [staff.author, { kind: 'workflow', key: 'recall' }, { kind: 'business_phone' }, { kind: 'break_glass' }] as RuleRequest['author'][]) {
      expect(reason({ kind: 'reply', author }, passing(LIVE, VOICE)), author.kind).toBe('call_state');
      expect(reason({ kind: 'proactive', author }, passing(LIVE, VOICE)), author.kind).toBe('call_state');
    }
    // A call that is not the agent's (ringing out, at the desk, in the box): nobody speaks through it, nobody dials.
    for (const req of [assistant, system, staff, dial()]) expect(reason(req, passing({ call: { agent: false } }, VOICE))).toBe('call_state');
  });

  it('a send into a call ignores opt-outs, the window and the daily cap, but not the per-call cap', () => {
    const everything = passing(
      { ...LIVE, optedOut: true, optedOutAt: ago(HOUR / 2), smsOptedOut: true, paused: true, patientToday: ['recall'], patientWeek: 5, fictional: true, voiceProvider: 'twilio' },
      { ...VOICE, last_inbound_at: ago(3 * 24 * HOUR), last_outbound_at: ago(HOUR) },
    );
    expect(reason(assistant, everything, SUNDAY)).toBe('allowed:reply');
    expect(reason(system, everything, SUNDAY)).toBe('allowed:reply');
    // The assistant's 20 per call (assistantMessages is counted from the call's start); the 911 still gets through.
    expect(reason(assistant, passing({ ...LIVE, assistantMessages: AI_REPLY_LIMIT - 1 }, VOICE))).toBe('allowed:reply');
    expect(reason(assistant, passing({ ...LIVE, assistantMessages: AI_REPLY_LIMIT }, VOICE))).toBe('reply_cap');
    expect(reason(assistant, passing({ ...LIVE, assistantMessages: AI_REPLY_LIMIT, emergency: true }, VOICE))).toBe('allowed:reply');
    expect(reason(system, passing({ ...LIVE, assistantMessages: AI_REPLY_LIMIT }, VOICE))).toBe('allowed:reply');
    // Rule 1 still holds.
    expect(reason(assistant, passing({ ...LIVE, hasProvider: false }, VOICE))).toBe('no_channel');
  });

  it('only a workflow can dial, and only with no call on the thread', () => {
    expect(reason(dial(), passing(MOCK, VOICE))).toBe('allowed:proactive');
    // A dial is proactive whatever the request says: a call never answers a text.
    expect(reason({ ...dial(), kind: 'reply' }, passing(MOCK, VOICE))).toBe('call_state');
    for (const req of [assistant, system, staff, { kind: 'proactive', author: { kind: 'assistant' } } as RuleRequest, { kind: 'proactive', author: { kind: 'staff', id: 3 } } as RuleRequest]) {
      expect(reason(req, passing(MOCK, VOICE)), req.author.kind).toBe('call_state');
    }
    expect(reason(dial(), passing(LIVE, VOICE))).toBe('call_state');
  });

  it('a dial is blocked by a voice or an SMS opt-out, by Pause all outreach, outside the window and by the caps', () => {
    // An opt-out holds even after the patient wrote or called since: a dial is never a reply.
    const wroteSince = { ...VOICE, last_inbound_at: ago(HOUR / 4) };
    expect(reason(dial(), passing({ ...MOCK, optedOut: true, optedOutAt: ago(HOUR) }, wroteSince))).toBe('opted_out');
    expect(reason(dial(), passing({ ...MOCK, smsOptedOut: true }, wroteSince))).toBe('opted_out');
    expect(reason(dial(), passing({ ...MOCK, paused: true }, VOICE))).toBe('paused');
    expect(reason(dial(), passing(MOCK, VOICE), SUNDAY)).toBe('outside_window');
    expect(reason(dial(), passing({ ...MOCK, patientToday: ['balance'] }, VOICE))).toBe('daily_cap');
    expect(reason(dial(), passing({ ...MOCK, patientWeek: 3 }, VOICE))).toBe('weekly_cap');
    expect(reason(dial(), passing({ ...MOCK, workflowToday: 50 }, VOICE))).toBe('batch_cap');
    const v = decide(dial(), passing(MOCK, VOICE), SUNDAY, PROFILE);
    expect(v).toMatchObject({ allowed: false, kind: 'proactive', reason: 'outside_window' });
    expect(v.allowed ? null : v.next_window_at).not.toBeNull();
  });

  it('in fictional mode, a reply into a live call to a number off the allowlist is refused not_allowlisted, and one on it is allowed', () => {
    const offList = { ...LIVE, fictional: true, voiceProvider: 'twilio_voice', allowlisted: false };
    for (const req of [assistant, system]) {
      expect(reason(req, passing(offList, VOICE)), req.author.kind).toBe('not_allowlisted');
      expect(decide(req, passing(offList, VOICE), NOW, PROFILE), req.author.kind).toMatchObject({ allowed: false, kind: 'reply', reason: 'not_allowlisted' });
      expect(reason(req, passing({ ...offList, allowlisted: true }, VOICE)), req.author.kind).toBe('allowed:reply');
    }
    // The 911 too: rule 2 holds for the gate's emergency message, as on WhatsApp.
    expect(reason(assistant, passing({ ...offList, emergency: true }, VOICE))).toBe('not_allowlisted');
    // A voice channel with no provider key is not FD-63's mock: it holds as for a real one.
    expect(reason(assistant, passing({ ...offList, voiceProvider: null }, VOICE))).toBe('not_allowlisted');
    // As for a dial: FD-63's mock reaches only fictional numbers, and real data reaches anyone.
    expect(reason(assistant, passing({ ...offList, ...MOCK }, VOICE))).toBe('allowed:reply');
    expect(reason(assistant, passing({ ...offList, fictional: false }, VOICE))).toBe('allowed:reply');
  });

  it('in fictional mode a real voice provider dials only allowlisted numbers', () => {
    expect(reason(dial(), passing({ fictional: true, voiceProvider: 'mock_voice' }, VOICE))).toBe('allowed:proactive');
    expect(reason(dial(), passing({ fictional: true, voiceProvider: 'twilio_voice' }, VOICE))).toBe('not_allowlisted');
    expect(reason(dial(), passing({ fictional: true, voiceProvider: null }, VOICE))).toBe('not_allowlisted');
    expect(reason(dial(), passing({ fictional: true, voiceProvider: 'twilio_voice', allowlisted: true }, VOICE))).toBe('allowed:proactive');
    expect(reason(dial(), passing({ fictional: false, voiceProvider: 'twilio_voice' }, VOICE))).toBe('allowed:proactive');
  });

  it('in fictional mode a real SMS provider texts only allowlisted numbers, replies included; the mock texts anyone', () => {
    // FD-154. The helper's thread is an SMS thread the patient wrote to an hour ago.
    const reply: RuleRequest = { kind: 'reply', author: { kind: 'assistant' } };
    for (const req of [reply, { kind: 'reply', author: { kind: 'staff', id: 7 } } as RuleRequest, workflow('recall')]) {
      expect(reason(req, passing({ smsProvider: 'twilio_sms' })), req.author.kind).toBe('not_allowlisted');
      expect(reason(req, passing({ smsProvider: 'twilio_sms', allowlisted: true })), req.author.kind).toMatch(/^allowed:/);
      expect(reason(req, passing({ smsProvider: 'mock_sms' })), req.author.kind).toMatch(/^allowed:/);
    }
    // Rule 2 comes before every exception: an emergency, an opt-out confirmation and a valid web request are held too.
    for (const o of [{ emergency: true }, { optedOut: true, confirmsOptOut: true }, { web_request: 'valid' as const }]) {
      expect(reason(reply, passing({ smsProvider: 'twilio_sms', ...o })), JSON.stringify(o)).toBe('not_allowlisted');
    }
    // Any provider of the store but the mock is held, so a later real one is too.
    expect(reason(reply, passing({ smsProvider: 'other_sms' }))).toBe('not_allowlisted');
    // A provider with no store row (a test's fake) is as before.
    expect(reason(reply, passing({ smsProvider: null }))).toBe('allowed:reply');
    expect(reason(reply, passing({ smsProvider: 'twilio_sms', fictional: false }))).toBe('allowed:reply');
  });
});
