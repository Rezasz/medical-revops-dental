import { describe, expect, it } from 'vitest';
import { AI_REPLY_LIMIT } from '../ai/engine.js';
import type { OutreachPriority, PracticeProfile } from '../contracts.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { decide, effectiveKind, type GateFacts, type RuleConversation, type RuleRequest } from './rules.js';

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
    paused: false,
    assistantMessages: 0,
    patientToday: [],
    patientWeek: 0,
    workflowToday: 0,
    batchCap: 50,
    ...o,
  };
}

const workflow = (priority: OutreachPriority, key = 'recall'): RuleRequest => ({ kind: 'proactive', author: { kind: 'workflow', key }, workflow: { key, priority } });
const reason = (req: RuleRequest, facts: GateFacts, now = NOW): string => {
  const v = decide(req, facts, now, PROFILE);
  return v.allowed ? `allowed:${v.kind}` : v.reason;
};

describe('the gate rules', () => {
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
    const answered = passing({ optedOut: true }, { last_inbound_at: ago(2 * HOUR), last_outbound_at: ago(HOUR) });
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
