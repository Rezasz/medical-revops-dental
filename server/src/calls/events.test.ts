import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { callRig, callRow, CLOSED_AT, mockCall, OPEN_AT, PRACTICE_PHONE, say, scripted, settle, until, type CallRig } from '../../test/calls.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import { listEvents, listMessages, openPatientConversation, recordOutbound, updateConversation } from '../conversations/core.js';
import { listVoiceOutbox } from '../mocks/voice/module.js';
import { callerSays, placeOutboundCall, setDesk, simulateInboundCall } from '../mocks/voice/calls.js';
import { getVoiceSettings, saveVoiceSettings } from './coverage.js';

// FD-64's incoming calls, caller turns and statuses, end to end over FD-63's provider. Invented numbers only.
const CALLER = '+16025550171';
const SECOND = '+14805550172';
const THIRD = '+16235550173';

let open: CallRig[] = [];
afterEach(async () => {
  for (const r of open.splice(0)) await r.close();
});
async function rig(at: string, model = scripted({})): Promise<CallRig> {
  const r = await callRig({ at, model });
  open.push(r);
  return r;
}

describe('incoming calls', () => {
  it('after hours the agent answers with the greeting and the after-hours line, and the call is recorded', async () => {
    const r = await rig(CLOSED_AT);
    const { id } = simulateInboundCall(r.m.ctx, { from: CALLER });
    await until('the agent answers', () => callRow(r.db, id)?.answered_by === 'agent');
    await settle(r);
    const row = callRow(r.db, id)!;
    expect(row).toMatchObject({ direction: 'inbound', after_hours: 1, coverage: 'after_hours_overflow', state: 'in_progress', handled_by: 'agent', answered_by: 'agent' });
    const greeting = `${getVoiceSettings(r.db).greeting} ${DEFAULT_ASSISTANT_SETTINGS.greetings.after_hours}`;
    expect(mockCall(r, id).turns.map((t) => [t.speaker, t.text])).toEqual([['agent', greeting]]);
    const said = listMessages(r.db, row.conversation_id).filter((m) => m.direction === 'out');
    expect(said.map((m) => [m.kind, m.author_kind, m.body])).toEqual([['call_turn', 'assistant', greeting]]);
    expect(listEvents(r.db, row.conversation_id).filter((e) => e.type === 'call_started').map((e) => e.detail)).toEqual([{ call_id: row.id, direction: 'inbound' }]);
  });

  it('during hours a free desk takes the call under the default; a busy desk sends it to the agent', async () => {
    const r = await rig(OPEN_AT);
    setDesk(r.m.ctx, 'free');
    const desk = simulateInboundCall(r.m.ctx, { from: CALLER });
    await until('the desk answers', () => callRow(r.db, desk.id)?.answered_by === 'desk');
    expect(callRow(r.db, desk.id)).toMatchObject({ after_hours: 0, handled_by: 'staff', answered_by: 'desk' });
    expect(mockCall(r, desk.id).turns).toEqual([]);

    setDesk(r.m.ctx, 'busy');
    const agent = simulateInboundCall(r.m.ctx, { from: SECOND });
    await until('the agent answers', () => callRow(r.db, agent.id)?.answered_by === 'agent');
    expect(callRow(r.db, agent.id)).toMatchObject({ after_hours: 0, handled_by: 'agent' });
    expect(mockCall(r, agent.id).turns.map((t) => t.text)).toEqual([getVoiceSettings(r.db).greeting]);
  });

  it('no LLM, an assistant switched off or a live agent call on the number → the desk', async () => {
    const r = await rig(CLOSED_AT);
    // The desk is busy, so a call the agent does not take reaches the box.
    setDesk(r.m.ctx, 'busy');
    // The thread's assistant switched off.
    const off = openPatientConversation(r.db, { channel: 'voice', address: CALLER }, { kind: 'system' }).conversation;
    updateConversation(r.db, off.id, { assistant: 'off' }, { kind: 'system' });
    const first = simulateInboundCall(r.m.ctx, { from: CALLER });
    await until('the box answers', () => callRow(r.db, first.id)?.answered_by === 'voicemail');
    expect(callRow(r.db, first.id)).toMatchObject({ handled_by: null });
    expect(mockCall(r, first.id).turns).toEqual([]);

    // A live agent call on the number: the second call goes to the desk.
    const live = simulateInboundCall(r.m.ctx, { from: SECOND });
    await until('the agent answers', () => callRow(r.db, live.id)?.answered_by === 'agent');
    const again = simulateInboundCall(r.m.ctx, { from: SECOND });
    await until('the box answers the second', () => callRow(r.db, again.id)?.answered_by === 'voicemail');
    expect(callRow(r.db, again.id)).toMatchObject({ handled_by: null });

    // No model configured: no key for the phone calls' provider (FD-83).
    r.deps.chatModel.keyed = (task) => task !== 'voice_chat';
    const noModel = simulateInboundCall(r.m.ctx, { from: THIRD });
    await until('the box answers the third', () => callRow(r.db, noModel.id)?.answered_by === 'voicemail');
    expect(callRow(r.db, noModel.id)).toMatchObject({ handled_by: null });
    expect(mockCall(r, noModel.id).turns).toEqual([]);
  });

  it('two incoming events for one call at once make one row', async () => {
    const r = await rig(CLOSED_AT);
    const file = r.db.name;
    const start = new Int32Array(new SharedArrayBuffer(4));
    const workers = [0, 1].map(
      () =>
        new Worker(new URL('./events.race.worker.mjs', import.meta.url), {
          execArgv: ['--experimental-transform-types', '--no-warnings'],
          workerData: { file, clock: r.now(), callId: 'call_race_1', from: CALLER, start: start.buffer },
        }),
    );
    const outcomes = workers.map(
      (w) =>
        new Promise<{ created?: boolean; id?: number; error?: string }>((resolve, reject) => {
          w.on('error', reject);
          w.on('message', (msg: unknown) => {
            if (msg !== 'ready') resolve(msg as { created?: boolean; id?: number });
          });
        }),
    );
    await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const results = await Promise.all(outcomes);
    expect(results.map((x) => x.error ?? null)).toEqual([null, null]);
    expect(results.filter((x) => x.created).length).toBe(1);
    expect(new Set(results.map((x) => x.id)).size).toBe(1);
    expect(r.db.prepare("SELECT COUNT(*) FROM calls WHERE provider_call_id = 'call_race_1'").pluck().get()).toBe(1);
    const conv = callRow(r.db, 'call_race_1')!.conversation_id;
    expect(listEvents(r.db, conv).filter((e) => e.type === 'call_started')).toHaveLength(1);
  });
});

describe('caller turns', () => {
  it("a caller's turn runs one assistant turn at once and its reply is spoken into the call", async () => {
    const r = await rig(CLOSED_AT, scripted({ classify: { scenario_key: 'hours' }, loop: [() => say('We open at 7:30 tomorrow morning.')] }));
    const { id } = simulateInboundCall(r.m.ctx, { from: CALLER });
    await until('the agent answers', () => callRow(r.db, id)?.answered_by === 'agent');
    callerSays(r.m.ctx, id, 'What time do you open tomorrow?');
    await until('the reply is spoken', () => mockCall(r, id).turns.length === 3);
    await settle(r);
    const conv = callRow(r.db, id)!.conversation_id;
    expect(r.db.prepare('SELECT COUNT(*) FROM assistant_turns WHERE conversation_id = ?').pluck().get(conv)).toBe(1);
    expect(mockCall(r, id).turns.map((t) => [t.speaker, t.text]).slice(1)).toEqual([
      ['caller', 'What time do you open tomorrow?'],
      ['agent', 'We open at 7:30 tomorrow morning.'],
    ]);
    const turns = listMessages(r.db, conv).filter((m) => m.kind === 'call_turn');
    expect(turns.map((m) => [m.direction, m.author_kind])).toEqual([
      ['out', 'assistant'],
      ['in', 'patient'],
      ['out', 'assistant'],
    ]);
  });

  it('a voicemail turn is recorded and never answered; the call hands off to the front office', async () => {
    const r = await rig(OPEN_AT);
    saveVoiceSettings(r.db, { ...getVoiceSettings(r.db), coverage: 'off' });
    setDesk(r.m.ctx, 'busy');
    // FD-15's handlers never see a voicemail turn: the assistant is not even asked.
    const asked: number[] = [];
    const onInbound = r.deps.assistantTrigger.onInbound.bind(r.deps.assistantTrigger);
    r.deps.assistantTrigger.onInbound = (result) => {
      if (result.message) asked.push(result.message.id);
      onInbound(result);
    };
    const { id } = simulateInboundCall(r.m.ctx, { from: CALLER });
    await until('the box answers', () => callRow(r.db, id)?.answered_by === 'voicemail');
    callerSays(r.m.ctx, id, 'Hi, this is about my cleaning next week, please call me back.');
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    await settle(r);
    const row = callRow(r.db, id)!;
    expect(row).toMatchObject({ state: 'ended', end_reason: 'voicemail', outcome: 'voicemail', handled_by: null });
    const msgs = listMessages(r.db, row.conversation_id).filter((m) => m.kind === 'call_turn');
    expect(msgs.map((m) => [m.direction, m.body])).toEqual([['in', 'Hi, this is about my cleaning next week, please call me back.']]);
    expect(r.db.prepare('SELECT COUNT(*) FROM assistant_turns WHERE conversation_id = ?').pluck().get(row.conversation_id)).toBe(0);
    expect(asked).toEqual([]);
    expect(listEvents(r.db, row.conversation_id).filter((e) => e.type === 'handoff').map((e) => e.detail)).toEqual([{ team: 'front_office', via: 'voicemail' }]);
  });

  it('a status before the dial is stored is 409 and lands on retry', async () => {
    const r = await rig(OPEN_AT);
    // The provider rings before the app has stored the dial's message (the gate stores it as the send returns).
    const conv = openPatientConversation(r.db, { channel: 'voice', address: CALLER }, { kind: 'system' }).conversation;
    const { id } = placeOutboundCall(r.m.ctx, { from: PRACTICE_PHONE, to: CALLER, say: 'Hi, this is the practice calling about your visit.' });
    await until('the first status is refused', () => listVoiceOutbox(r.m.ctx).find((e) => e.event.call_id === id && e.last_status === 409));
    expect(callRow(r.db, id)).toBeUndefined();
    const dial = recordOutbound(r.db, conv.id, {
      body: 'Hi, this is the practice calling about your visit.',
      author: { kind: 'workflow', key: 'recall' },
      delivery: 'sent',
      provider_message_id: id,
      kind: 'call_turn',
    });
    // The provider retries after its delay.
    r.advance(1_000);
    await until('the retry lands', () => callRow(r.db, id));
    await until('the event is delivered', () => listVoiceOutbox(r.m.ctx).find((e) => e.event.call_id === id && e.state === 'delivered'));
    expect(callRow(r.db, id)).toMatchObject({ direction: 'outbound', state: 'ringing', conversation_id: conv.id, dial_message_id: dial.id, message_floor: dial.id - 1 });
  });
});
