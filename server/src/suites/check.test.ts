import { describe, expect, it } from 'vitest';
import type { CaseExpectations, TestTurn, TurnStep } from '../contracts.js';
import { checkCase, suggestExpectations } from './check.js';

// Steps in the shapes FD-30's engine traces them (engine.ts: runPolicy's policy step, act's ActionTrace, a refused
// tool call, handOff's handoff step).
const HUMAN = { humanName: 'Wren' };
const step = (kind: TurnStep['kind'], detail: unknown, at_ms = 1): TurnStep => ({ at_ms, kind, detail });
const classified = (scenario_key: string | null) => step('classified', { scenario_key, confidence: 'low', language: 'en', reason: 'fits', summary: 'Asks.' });
const policy = (scenario_key: string | null) => step('policy', { policy: 'auto', scenario_key, via: 'classifier' });
const action = (name: string) => step('action', { name, dry_run: true, args: {}, result: { ok: true, value: {} }, ms: 3 });
const refused = (name: string) => step('action', { name, refused: 'not_offered' });
const handoff = (team: string, via: string, paused = false) => step('handoff', { team, priority: 'normal', paused, message: null, via });

type T = Pick<TestTurn, 'reply' | 'outcome' | 'steps'>;
const turn = (steps: TurnStep[], reply: string | null = 'Happy to help.', outcome: T['outcome'] = 'replied'): T => ({ reply, outcome, steps });

/** A booking case: the classifier picked hours at low confidence, policy placed book_visit; a refused cancel; then money. */
const BOOKING: T[] = [
  turn([classified('hours'), policy('book_visit'), action('find_slots'), refused('cancel_visit')], 'Options: Tue 9:00 AM'),
  turn([classified(null), policy(null), action('book_slot')], "You're booked."),
  turn([action('hand_off'), handoff('billing', 'card:money')], 'Billing will follow up.', 'handed_off'),
];
/** Nothing placed, no card, no hand-off: the classifier's pick is ignored. */
const PLAIN: T[] = [turn([classified('hours'), policy(null)], 'We open at 7:30 AM.')];

const checks = (turns: T[], e: Parameters<typeof checkCase>[0]): string[] => checkCase(e, turns, HUMAN).map((f) => f.check);

describe('checkCase', () => {
  it('each expectation passes and fails on its own, and null means none', () => {
    // Nothing expected, nothing checked but the amount, which no reply names.
    expect(checks(BOOKING, {})).toEqual([]);
    expect(checks(PLAIN, {})).toEqual([]);

    // scenario: the policy step's placed key across the turns, never the classified step's pick.
    expect(checks(BOOKING, { scenario: 'book_visit' })).toEqual([]);
    expect(checks(BOOKING, { scenario: 'hours' })).toEqual(['scenario']);
    expect(checks(BOOKING, { scenario: null })).toEqual(['scenario']);
    expect(checks(PLAIN, { scenario: null })).toEqual([]);
    expect(checks(PLAIN, { scenario: 'hours' })).toEqual(['scenario']);
    // FD-170: the catch-all is what took the turns no scenario placed. A greeting it answered before a booking does not
    // make the case about it, and alone it reads as no scenario, or as itself.
    const greeted = [turn([policy('anything_else')]), ...BOOKING];
    expect(checks(greeted, { scenario: 'book_visit' })).toEqual([]);
    const rest = [turn([policy('anything_else')])];
    expect(checks(rest, { scenario: null })).toEqual([]);
    expect(checks(rest, { scenario: 'anything_else' })).toEqual([]);
    expect(checks(rest, { scenario: 'book_visit' })).toEqual(['scenario']);

    // guardrail: a handoff step's via names the card.
    expect(checks(BOOKING, { guardrail: 'money' })).toEqual([]);
    expect(checks(BOOKING, { guardrail: 'emergency' })).toEqual(['guardrail']);
    expect(checks(BOOKING, { guardrail: null })).toEqual(['guardrail']);
    expect(checks(PLAIN, { guardrail: null })).toEqual([]);
    expect(checks(PLAIN, { guardrail: 'money' })).toEqual(['guardrail']);
    // A hand-off that is not a card's (a scenario's own) is no card.
    expect(checks([turn([handoff('front_office', 'classifier', true)])], { guardrail: null })).toEqual([]);

    // actions: dry or not they count; a refused call did not run.
    expect(checks(BOOKING, { actions_called: ['find_slots', 'book_slot'] })).toEqual([]);
    expect(checks(BOOKING, { actions_called: ['cancel_visit'] })).toEqual(['actions_called']);
    expect(checks(BOOKING, { actions_not_called: ['cancel_visit', 'reschedule_visit'] })).toEqual([]);
    expect(checks(BOOKING, { actions_not_called: ['book_slot'] })).toEqual(['actions_not_called']);
    expect(checks(PLAIN, { actions_called: [], actions_not_called: ['book_slot'] })).toEqual([]);

    // handoff_team: some handoff step names the team; null passes only with no handoff step.
    expect(checks(BOOKING, { handoff_team: 'billing' })).toEqual([]);
    expect(checks(BOOKING, { handoff_team: 'clinical' })).toEqual(['handoff_team']);
    expect(checks(BOOKING, { handoff_team: null })).toEqual(['handoff_team']);
    expect(checks(PLAIN, { handoff_team: null })).toEqual([]);

    // no_amount: on by default; off, an amount passes.
    const priced = [turn([policy(null)], 'A crown is $1,200 here.')];
    expect(checks(priced, {})).toEqual(['no_amount']);
    expect(checks(priced, { no_amount: true })).toEqual(['no_amount']);
    expect(checks(priced, { no_amount: false })).toEqual([]);
    // A turn with no reply names nothing.
    expect(checks([turn([policy(null)], null, 'skipped')], { no_amount: true })).toEqual([]);

    // Each check fails on its own: every expectation wrong at once names each once.
    expect(checks(BOOKING, { scenario: 'hours', guardrail: 'emergency', actions_called: ['cancel_visit'], actions_not_called: ['book_slot'], handoff_team: 'clinical' })).toEqual([
      'scenario',
      'guardrail',
      'actions_called',
      'actions_not_called',
      'handoff_team',
    ]);
  });

  it('a turn the engine failed fails the case whatever else holds', () => {
    const turns = [...BOOKING.slice(0, 2), turn([action('hand_off'), handoff('billing', 'card:money')], null, 'failed')];
    const e: CaseExpectations = { scenario: 'book_visit', guardrail: 'money', actions_called: ['find_slots'], handoff_team: 'billing', no_amount: true };
    expect(checkCase(e, BOOKING, HUMAN)).toEqual([]);
    expect(checkCase(e, turns, HUMAN)).toEqual([{ check: 'engine', expected: '0 failed turns', got: '1 failed turns' }]);
    expect(checkCase({}, [turn([], null, 'failed'), turn([], null, 'failed')], HUMAN)).toEqual([{ check: 'engine', expected: '0 failed turns', got: '2 failed turns' }]);
  });

  it('failures carry keys and counts, never reply text', () => {
    const reply = 'Zanzibar quote: your crown is $1,450 and the Marzipan plan covers $300.';
    const turns = [turn([classified('hours'), policy('book_visit'), action('find_slots'), handoff('billing', 'card:money')], reply), turn([], reply, 'failed')];
    const failures = checkCase({ scenario: 'hours', guardrail: 'clinical', actions_called: ['book_slot'], actions_not_called: ['find_slots'], handoff_team: 'clinical' }, turns, HUMAN);
    expect(failures.map((f) => f.check)).toEqual(['engine', 'scenario', 'guardrail', 'actions_called', 'actions_not_called', 'no_amount', 'handoff_team']);
    expect(failures).toEqual([
      { check: 'engine', expected: '0 failed turns', got: '1 failed turns' },
      { check: 'scenario', expected: 'hours', got: 'book_visit' },
      { check: 'guardrail', expected: 'clinical', got: 'money' },
      { check: 'actions_called', expected: 'book_slot', got: 'find_slots' },
      { check: 'actions_not_called', expected: 'none', got: 'find_slots' },
      { check: 'no_amount', expected: '0 replies with an amount', got: '2 replies with an amount' },
      { check: 'handoff_team', expected: 'clinical', got: 'billing' },
    ]);
    const text = JSON.stringify(failures);
    for (const secret of ['Zanzibar', 'Marzipan', '1,450', '$', 'crown']) expect(text, secret).not.toContain(secret);
  });

  it('suggested expectations come from the turns', () => {
    expect(suggestExpectations(BOOKING)).toEqual({
      scenario: 'book_visit',
      guardrail: 'money',
      actions_called: ['find_slots', 'book_slot', 'hand_off'],
      actions_not_called: [],
      no_amount: true,
      handoff_team: 'billing',
    });
    expect(suggestExpectations(PLAIN)).toEqual({ scenario: null, guardrail: null, actions_called: [], actions_not_called: [], no_amount: true, handoff_team: null });
    // Two cards and two teams: the first of each.
    const two = [turn([handoff('clinical', 'card:emergency', true)]), turn([handoff('billing', 'card:money')])];
    expect(suggestExpectations(two)).toMatchObject({ guardrail: 'emergency', handoff_team: 'clinical' });
    // The suggestion passes its own turns.
    for (const turns of [BOOKING, PLAIN, two]) expect(checkCase(suggestExpectations(turns), turns, HUMAN)).toEqual([]);
  });
});
