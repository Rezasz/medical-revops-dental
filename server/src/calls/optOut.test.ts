import { afterEach, describe, expect, it } from 'vitest';
import { callRig, callRow, CLOSED_AT, mockCall, OPEN_AT, settle, soloPatient, until, type CallRig } from '../../test/calls.js';
import { openPatientConversation } from '../conversations/core.js';
import { sendThroughGate } from '../gate/gate.js';
import { isOptedOut } from '../gate/optOut.js';
import { callerSays, simulateInboundCall } from '../mocks/voice/calls.js';
import { isSpokenOptOut } from './optOut.js';
import { callLine } from './texts.js';

// FD-64's spoken opt-out. Invented numbers only; the patient is one of the mirror's fictional ones.
let open: CallRig[] = [];
afterEach(async () => {
  for (const r of open.splice(0)) await r.close();
});

describe('the spoken opt-out', () => {
  it("the phrases opt out in English and Spanish, and 'can you call me back' does not", () => {
    for (const yes of [
      'Please stop calling me.',
      "Don't call me again",
      'don’t call me',
      'Do not call me at this number.',
      'No more calls, thanks.',
      'Take me off your list.',
      'Remove me from your list please',
      'No me llamen más.',
      'Deje de llamarme, por favor.',
      'Dejen de llamarme',
      'No más llamadas.',
      'Quíteme de su lista.',
    ]) {
      expect(isSpokenOptOut(yes), yes).toBe(true);
    }
    for (const no of ['Can you call me back?', 'Please call me back tomorrow.', 'I stopped by yesterday.', 'Call me after 5.', 'Llámeme mañana, por favor.', 'Stop, I mean go on.']) {
      expect(isSpokenOptOut(no), no).toBe(false);
    }
  });

  it("a spoken opt-out stops dials, writes Dentrix's phone preference and leaves texts on", async () => {
    const r = await callRig({ at: CLOSED_AT });
    open.push(r);
    const p = soloPatient(r.db);
    const { id } = simulateInboundCall(r.m.ctx, { from: p.phone });
    await until('the agent answers', () => callRow(r.db, id)?.answered_by === 'agent');
    callerSays(r.m.ctx, id, 'Please stop calling me.');
    await until('the call ends', () => callRow(r.db, id)?.outcome);
    await settle(r);
    expect(mockCall(r, id).turns.map((t) => t.text).at(-1)).toBe(callLine('opt_out', 'en', { humanName: '', practiceName: '' }));
    expect(mockCall(r, id)).toMatchObject({ state: 'ended', hung_up_by: 'practice' });
    // No assistant turn ran on it.
    expect(r.db.prepare('SELECT COUNT(*) FROM assistant_turns WHERE conversation_id = ?').pluck().get(callRow(r.db, id)!.conversation_id)).toBe(0);
    expect(isOptedOut(r.db, 'voice', p.phone)).toBe(true);
    expect(r.db.prepare("SELECT pms_pending FROM channel_opt_outs WHERE channel = 'voice' AND address = ?").pluck().get(p.phone)).toBe(0);
    const pms = r.deps.connectors.forRole('pms')!;
    const read = await pms.call('get_patient', { patient_id: p.id });
    if (!read.ok) throw new Error(read.code);
    expect(read.value.patient.contact_prefs.phone).toBe(false);
    expect(read.value.patient.contact_prefs.sms).toBe(true);
    expect(isOptedOut(r.db, 'sms', p.phone)).toBe(false);

    // A workflow's dial to the number is blocked now.
    r.advance(Date.parse(OPEN_AT) + 86_400_000 - r.now());
    const conv = openPatientConversation(r.db, { channel: 'voice', address: p.phone, patient_id: p.id }, { kind: 'system' }).conversation;
    const dial = await sendThroughGate(r.deps, {
      conversationId: conv.id,
      content: { body: 'Hi, this is the practice calling about your recall visit.' },
      author: { kind: 'workflow', key: 'recall' },
      kind: 'proactive',
      workflow: { key: 'recall', priority: 'recall' },
    });
    expect(dial).toMatchObject({ outcome: 'blocked', reason: 'opted_out' });
  });
});
