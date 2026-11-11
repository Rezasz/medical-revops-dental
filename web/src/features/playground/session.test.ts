import type { PlaygroundMessage, PlaygroundSession, PlaygroundTurn } from '@contracts';
import { describe, expect, it } from 'vitest';
import { composerOf, initialPage, needsNewSession, openersScenario, PAUSED_NOTICE, reduce, shownTurn, startOverOf } from './session';

const AT = '2026-11-10T17:00:00.000Z';
const session: PlaygroundSession = { id: 7, channel: 'sms', patient: { id: 'pat_1', name: 'Jane Doe' }, identity: 'verified', assistant: 'on', scenario_key: 'book_visit', created_at: AT };
const msg = (id: number, direction: 'in' | 'out', body: string, turn_id: number | null): PlaygroundMessage => ({ id, direction, body, turn_id, at: AT });
const turn = (id: number, paused = false): PlaygroundTurn => ({
  id,
  outcome: 'handed_off',
  scenario_key: null,
  steps: [{ at_ms: 0, kind: 'handoff', detail: { team: 'billing', paused, via: 'card:money' } }],
  tokens_in: null,
  tokens_out: null,
  latency_ms: 30,
});

describe('playground page state', () => {
  it("sending, a turn's arrival, a pause and Start over move the page's state", () => {
    let s = reduce(initialPage, { type: 'loaded', session, messages: [], turns: [] });
    expect(s).toMatchObject({ session, messages: [], turns: [], running: false });
    expect(shownTurn(s)).toBeNull();

    s = reduce(s, { type: 'sending', body: 'How much is a crown?', at: AT });
    expect(s.running).toBe(true);
    expect(s.messages).toEqual([{ id: -1, direction: 'in', body: 'How much is a crown?', turn_id: null, at: AT }]);
    expect(composerOf(s)).toMatchObject({ canSend: false, typing: true });

    // The arrival replaces the pending message with the stored ones and shows its turn.
    const first = turn(1);
    s = reduce(s, { type: 'turn', messages: [msg(10, 'in', 'How much is a crown?', 1), msg(11, 'out', 'Billing will follow up.', 1)], turn: first });
    expect(s.messages.map((m) => m.id)).toEqual([10, 11]);
    expect(s.running).toBe(false);
    expect(shownTurn(s)).toEqual(first);
    expect(s.session?.assistant).toBe('on');
    expect(composerOf(s)).toMatchObject({ canSend: true, typing: false, notice: null });

    // A failed send drops the pending message and says why.
    s = reduce(reduce(s, { type: 'sending', body: 'Hello?', at: AT }), { type: 'failed', error: 'turn running' });
    expect(s.messages.map((m) => m.id)).toEqual([10, 11]);
    expect([s.running, s.error]).toEqual([false, 'turn running']);

    // A hand-off that paused the assistant pauses the session.
    const second = turn(2, true);
    s = reduce(reduce(s, { type: 'sending', body: 'Can I talk to a person?', at: AT }), { type: 'turn', messages: [msg(12, 'in', 'Can I talk to a person?', 2)], turn: second });
    expect(s.error).toBeNull();
    expect(s.session?.assistant).toBe('paused');
    expect(shownTurn(s)).toEqual(second);
    // Clicking an earlier reply shows its turn; a new arrival shows the newest again.
    s = reduce(s, { type: 'select', turnId: 1 });
    expect(shownTurn(s)).toEqual(first);

    // Start over: the same channel and player, a fresh state.
    expect(startOverOf(s.session as PlaygroundSession)).toEqual({ channel: 'sms', patient_id: 'pat_1', scenario_key: 'book_visit' });
    s = reduce(s, { type: 'start_over' });
    expect(s).toEqual({ ...initialPage });
    s = reduce(s, { type: 'loaded', session: { ...session, id: 8 }, messages: [], turns: [] });
    expect(s.session?.assistant).toBe('on');

    // A change of channel or player wants a new session; the same setup does not.
    expect(needsNewSession(s.session, { channel: 'sms', patient: { id: 'pat_1', name: 'Jane Doe' } })).toBe(false);
    expect(needsNewSession(s.session, { channel: 'email', patient: { id: 'pat_1', name: 'Jane Doe' } })).toBe(true);
    expect(needsNewSession(s.session, { channel: 'sms', patient: null })).toBe(true);
    expect(needsNewSession(null, { channel: 'sms', patient: null })).toBe(true);
  });

  it('a paused session keeps the composer and says staff would answer', () => {
    const s = reduce(initialPage, { type: 'loaded', session: { ...session, assistant: 'paused' }, messages: [], turns: [] });
    expect(composerOf(s)).toEqual({ canSend: true, typing: false, notice: PAUSED_NOTICE });
    expect(PAUSED_NOTICE).toBe('The assistant is paused — staff would answer now.');
    // Before any session the composer still sends: the first message starts one.
    expect(composerOf(initialPage)).toEqual({ canSend: true, typing: false, notice: null });
  });

  it("the openers follow the open session's scenario, else the page's", () => {
    // A reopened session shows its own scenario's openers, whatever the address says.
    expect(openersScenario(session, null)).toBe('book_visit');
    expect(openersScenario(session, 'billing')).toBe('book_visit');
    // An open session with no scenario shows the general openers, not the page's.
    expect(openersScenario({ ...session, scenario_key: null }, 'billing')).toBeNull();
    // With no session open, the address's scenario starts the page.
    expect(openersScenario(null, 'billing')).toBe('billing');
    expect(openersScenario(null, null)).toBeNull();
  });
});
