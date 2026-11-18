import { afterEach, describe, expect, it } from 'vitest';
import { callRig, callRow, CLOSED_AT, kindOf, mockCall, OPEN_AT, say, scripted, settle, soloPatient, until, type CallRig } from '../../test/calls.js';
import { captureLogger, fakeChatModel, type FakeChatModel } from '../../test/helpers.js';
import { detectInbound } from '../assistant/guardrails/detect.js';
import { fixedMessage } from '../assistant/guardrails/messages.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import { saveCallbackHours } from '../callbacks/book.js';
import { createCallbackOffer, createCallbackResponder } from '../callbacks/offers.js';
import type { CallbackHours, TurnStep } from '../contracts.js';
import { listEvents, listMessages, openPatientConversation, recordOutbound, updateConversation } from '../conversations/core.js';
import { sendThroughGate } from '../gate/gate.js';
import { callerHangsUp, callerSays, setCallee, setDesk, simulateInboundCall } from '../mocks/voice/calls.js';
import { afterTurn } from './runner.js';
import { callLine } from './texts.js';

// FD-64's runner: a caller's turn through FD-30's engine, then the call goes on, moves or ends. Invented numbers only.
const CALLER = '+16025550174';
const HUMAN = DEFAULT_ASSISTANT_SETTINGS.human_name.split(/\s+/)[0] as string;
const EMERGENCY = 'My face is swelling up and I have a fever of 102';
const PERSON = 'Can I talk to a real person please?';
const PRACTICE = 'Atlantic Dental';
const vars = { humanName: HUMAN, practiceName: PRACTICE };
const EMERGENCY_911 = fixedMessage('emergency_911', 'en', { humanName: '' });

let open: CallRig[] = [];
afterEach(async () => {
  for (const r of open.splice(0)) await r.close();
});
async function rig(at: string, model: FakeChatModel = scripted({}), log = captureLogger()): Promise<CallRig> {
  const r = await callRig({ at, model, log });
  open.push(r);
  return r;
}

/** A caller the agent has answered and greeted. */
async function answered(r: CallRig, from = CALLER): Promise<string> {
  const { id } = simulateInboundCall(r.m.ctx, { from });
  await until('the agent answers', () => callRow(r.db, id)?.answered_by === 'agent');
  return id;
}

/** The caller speaks, and the app answers: `turns` agent turns after it, or the call ends. */
async function speaks(r: CallRig, id: string, text: string): Promise<void> {
  const before = mockCall(r, id).turns.length;
  callerSays(r.m.ctx, id, text);
  await until('the app answers', () => mockCall(r, id).turns.length > before + 1 || mockCall(r, id).state === 'ended');
  await settle(r);
}

const agentSaid = (r: CallRig, id: string): string[] => mockCall(r, id).turns.filter((t) => t.speaker === 'agent').map((t) => t.text);

describe('afterTurn', () => {
  const step = (detail: object): TurnStep => ({ at_ms: 0, kind: 'handoff', detail });
  it('reads the hand-off from the turn steps, never from the reply', () => {
    const inbound = { open: true, direction: 'inbound' } as const;
    expect(afterTurn({ outcome: 'replied', steps: [] }, inbound)).toEqual({ kind: 'continue' });
    expect(afterTurn({ outcome: 'handed_off', steps: [step({ via: 'card:money', paused: false })] }, inbound)).toEqual({ kind: 'continue' });
    expect(afterTurn({ outcome: 'handed_off', steps: [step({ via: 'card:emergency', paused: false })] }, inbound)).toEqual({ kind: 'end', line: 'transfer', then: 'forward' });
    expect(afterTurn({ outcome: 'handed_off', steps: [step({ via: 'card:emergency', paused: false })] }, { ...inbound, open: false })).toEqual({ kind: 'end', line: 'closed', then: 'hangup' });
    expect(afterTurn({ outcome: 'handed_off', steps: [step({ via: 'card:person_request', paused: true })] }, { ...inbound, direction: 'outbound' })).toEqual({ kind: 'end', line: 'callback', then: 'hangup' });
    expect(afterTurn({ outcome: 'handed_off', steps: [step({ via: 'card:prescription', paused: true })] }, inbound)).toEqual({ kind: 'end', line: 'goodbye', then: 'hangup' });
    for (const outcome of ['blocked', 'failed', 'drafted', 'opted_out'] as const) {
      expect(afterTurn({ outcome, steps: [] }, inbound)).toEqual({ kind: 'end', line: 'goodbye', then: 'hangup' });
    }
    // The reply's words never move a call.
    expect(afterTurn({ outcome: 'replied', steps: [{ at_ms: 0, kind: 'reply', detail: { text: 'transferring you to the front desk' } }] }, inbound)).toEqual({ kind: 'continue' });
  });
});

describe('the call runner', () => {
  it('an emergency speaks 911, then transfers while open and ends when closed, urgent', async () => {
    const r = await rig(OPEN_AT);
    setDesk(r.m.ctx, 'busy');
    const id = await answered(r);
    setDesk(r.m.ctx, 'free');
    expect(detectInbound(EMERGENCY, { langs: ['en'], humanName: HUMAN }).map((h) => h.key)).toContain('emergency');
    await speaks(r, id, EMERGENCY);
    await until('the desk answers', () => mockCall(r, id).answered_by === 'desk');
    expect(agentSaid(r, id).slice(1)).toEqual([EMERGENCY_911, callLine('transfer', 'en', vars)]);
    callerHangsUp(r.m.ctx, id);
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    expect(callRow(r.db, id)).toMatchObject({ outcome: 'urgent_handoff', handoff_via: 'card:emergency', handled_by: 'agent' });

    // Closed: the closed line, and the call ends.
    const closed = await rig(CLOSED_AT);
    const late = await answered(closed);
    await speaks(closed, late, EMERGENCY);
    await until('the call ends', () => callRow(closed.db, late)?.outcome);
    expect(agentSaid(closed, late).slice(1)).toEqual([EMERGENCY_911, callLine('closed', 'en', vars)]);
    expect(mockCall(closed, late).answered_by).toBe('agent');
    expect(callRow(closed.db, late)).toMatchObject({ state: 'ended', outcome: 'urgent_handoff' });
  });

  it('asking for a person transfers while open', async () => {
    const r = await rig(OPEN_AT);
    setDesk(r.m.ctx, 'busy');
    const id = await answered(r);
    setDesk(r.m.ctx, 'free');
    await speaks(r, id, PERSON);
    await until('the desk answers', () => mockCall(r, id).answered_by === 'desk');
    expect(agentSaid(r, id).slice(1)).toEqual([fixedMessage('person_handoff', 'en', { humanName: HUMAN }, { voice: true }), callLine('transfer', 'en', vars)]);
    expect(JSON.parse(callRow(r.db, id)!.facts)).toMatchObject({ forwarded: true });
    // The desk has the call now: the caller's words get no assistant turn.
    const conv = callRow(r.db, id)!.conversation_id;
    const turns = r.db.prepare('SELECT COUNT(*) FROM assistant_turns WHERE conversation_id = ?').pluck();
    const before = turns.get(conv);
    callerHangsUp(r.m.ctx, id);
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    expect(turns.get(conv)).toBe(before);
    expect(callRow(r.db, id)).toMatchObject({ outcome: 'handed_off', handoff_via: 'card:person_request' });
  });

  it('a money question offers callback times in voice wording and a spoken pick books it', async () => {
    const r = await rig(OPEN_AT);
    const hours: CallbackHours = { teams: { billing: { days: { tue: [['13:00', '14:00']] }, per_slot: 1 } }, lead_minutes: 30 };
    saveCallbackHours(r.db, hours);
    r.deps.handoffOffers = [createCallbackOffer(r.deps)];
    r.deps.replyResponders = [createCallbackResponder(r.deps)];
    setDesk(r.m.ctx, 'busy');
    const id = await answered(r);
    await speaks(r, id, 'How much does a crown cost?');
    const offer = agentSaid(r, id).at(-1) as string;
    expect(offer).toMatch(/ Say one for today at 1:00 PM, or two for today at 1:15 PM\.$/);
    expect(mockCall(r, id).state).toBe('in_progress');
    await speaks(r, id, 'the first one');
    const conv = callRow(r.db, id)!.conversation_id;
    expect(r.db.prepare("SELECT team_key, state FROM callbacks WHERE conversation_id = ?").all(conv)).toEqual([{ team_key: 'billing', state: 'booked' }]);
    expect(mockCall(r, id).state).toBe('in_progress');
    callerHangsUp(r.m.ctx, id);
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    expect(callRow(r.db, id)).toMatchObject({ outcome: 'handed_off', handoff_team: 'billing' });
  });

  it('a prescription question ends with the goodbye after the hand-off', async () => {
    const r = await rig(OPEN_AT);
    setDesk(r.m.ctx, 'busy');
    const id = await answered(r);
    await speaks(r, id, 'I need a refill on my prescription.');
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    expect(agentSaid(r, id).slice(1)).toEqual([fixedMessage('prescription_handoff', 'en', { humanName: HUMAN }, { voice: true }), callLine('goodbye', 'en', vars)]);
    expect(callRow(r.db, id)).toMatchObject({ outcome: 'handed_off', handoff_via: 'card:prescription' });
  });

  it('a draft scenario hands off on voice and stores no draft', async () => {
    const r = await rig(OPEN_AT, scripted({ classify: { scenario_key: 'move_visit' } }));
    setDesk(r.m.ctx, 'busy');
    const id = await answered(r);
    await speaks(r, id, 'I need to move my cleaning to next week.');
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    const conv = callRow(r.db, id)!.conversation_id;
    expect(listMessages(r.db, conv).filter((m) => m.kind === 'draft')).toEqual([]);
    expect(agentSaid(r, id).slice(1)).toEqual([fixedMessage('person_handoff', 'en', { humanName: HUMAN }, { voice: true }), callLine('goodbye', 'en', vars)]);
    expect(callRow(r.db, id)).toMatchObject({ outcome: 'handed_off', handoff_via: 'move_visit' });
  });

  it('the 21st assistant turn in a call is blocked and the call ends', async () => {
    const r = await rig(CLOSED_AT, scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 tomorrow morning.')] }));
    const id = await answered(r);
    await settle(r);
    // The greeting and 19 more of the assistant's lines in this call: 20, the cap.
    const conv = callRow(r.db, id)!.conversation_id;
    for (let n = 0; n < 19; n += 1) {
      recordOutbound(r.db, conv, { body: `Earlier answer ${n}.`, author: { kind: 'assistant' }, delivery: 'sent', provider_message_id: `turn_earlier_${n}`, kind: 'call_turn' });
    }
    await speaks(r, id, 'What time do you open tomorrow?');
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    // No 21st assistant line: the goodbye (the system's) ends the call.
    expect(agentSaid(r, id).slice(1)).toEqual([callLine('goodbye', 'en', vars)]);
    const blocked = r.db.prepare("SELECT reason FROM send_log WHERE conversation_id = ? AND outcome = 'blocked'").pluck().all(conv);
    expect(blocked).toEqual(['reply_cap']);
    expect(callRow(r.db, id)).toMatchObject({ state: 'ended' });
  });

  it('a second call within the hour of a 911 still speaks it', async () => {
    const r = await rig(CLOSED_AT);
    const first = await answered(r);
    await speaks(r, first, EMERGENCY);
    await until('the first call ends', () => callRow(r.db, first)?.outcome);
    // The hand-off paused the thread's assistant; the team handled it and switched it back on.
    updateConversation(r.db, callRow(r.db, first)!.conversation_id, { assistant: 'on' }, { kind: 'system' });
    r.advance(10 * 60_000);
    const second = await answered(r);
    await speaks(r, second, EMERGENCY);
    await until('the second call ends', () => callRow(r.db, second)?.outcome);
    expect(agentSaid(r, first).slice(1)).toEqual([EMERGENCY_911, callLine('closed', 'en', vars)]);
    expect(agentSaid(r, second).slice(1)).toEqual([EMERGENCY_911, callLine('closed', 'en', vars)]);
    expect(callRow(r.db, second)).toMatchObject({ outcome: 'urgent_handoff' });
  });

  it('a caller who hangs up first ends the call once, with no error', async () => {
    // The model holds the turn until the caller has hung up.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const model = fakeChatModel(async (req) => {
      if (kindOf(req) === 'classify') {
        await held;
        return { content: JSON.stringify({ scenario_key: 'hours', confidence: 'high', language: 'en', reason: 'fits', flags: { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false }, summary: 'Hours.' }), tool_calls: [] };
      }
      if (kindOf(req) === 'check') return { content: JSON.stringify({ price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false }), tool_calls: [] };
      return say('We open at 7:30 tomorrow morning.');
    });
    const log = captureLogger();
    const r = await rig(CLOSED_AT, model, log);
    const id = await answered(r);
    callerSays(r.m.ctx, id, 'What time do you open tomorrow?');
    await until('the turn starts', () => model.requests.length > 0);
    callerHangsUp(r.m.ctx, id);
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    release();
    await settle(r);
    const conv = callRow(r.db, id)!.conversation_id;
    expect(listEvents(r.db, conv).filter((e) => e.type === 'call_ended')).toHaveLength(1);
    expect(callRow(r.db, id)).toMatchObject({ state: 'ended', end_reason: 'completed' });
    // The reply could not be said, the goodbye neither; the hang-up found the call ended and is done.
    const control = log.lines().filter((l) => l.msg === 'voice hangup');
    expect(control).toEqual([expect.objectContaining({ call_id: id, outcome: 'already_ended', level: 30 })]);
    expect(log.lines().filter((l) => (l.level as number) >= 50)).toEqual([]);
    expect(log.lines().filter((l) => l.msg === 'call control')).toEqual([expect.objectContaining({ action: 'hangup', outcome: 'done' })]);
  });

  it('on an outbound call, a person request ends with the callback line and never forwards', async () => {
    const r = await rig(OPEN_AT);
    const p = soloPatient(r.db);
    setCallee(r.m.ctx, p.phone, 'person');
    const conv = openPatientConversation(r.db, { channel: 'voice', address: p.phone, patient_id: p.id }, { kind: 'system' }).conversation;
    const dial = await sendThroughGate(r.deps, {
      conversationId: conv.id,
      content: { body: 'Hi, this is the practice calling about your recall visit.' },
      author: { kind: 'workflow', key: 'recall' },
      kind: 'proactive',
      workflow: { key: 'recall', priority: 'recall' },
    });
    expect(dial.outcome).toBe('sent');
    const id = dial.message?.provider_message_id as string;
    await until('the person answers', () => callRow(r.db, id)?.answered_by === 'person');
    expect(callRow(r.db, id)).toMatchObject({ direction: 'outbound', handled_by: 'agent', dial_message_id: dial.message?.id });
    await speaks(r, id, PERSON);
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    expect(agentSaid(r, id).slice(1)).toEqual([fixedMessage('person_handoff', 'en', { humanName: HUMAN }, { voice: true }), callLine('callback', 'en', vars)]);
    expect(mockCall(r, id).answered_by).toBe('person');
    expect(mockCall(r, id).desk_ms).toBe(0);
    expect(JSON.parse(callRow(r.db, id)!.facts)).toMatchObject({ forwarded: false });
    expect(callRow(r.db, id)).toMatchObject({ state: 'ended', outcome: 'handed_off' });
    expect(r.log.lines().filter((l) => l.msg === 'call control').map((l) => l.action)).toEqual(['hangup']);
  });
});
