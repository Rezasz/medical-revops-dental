import type { GuardrailCardView, TryHit } from '@contracts';
import { describe, expect, it } from 'vitest';
import { cardFooter, hitLine, segments } from './model';

const MONEY_MESSAGE = "I can't give prices or payment details by text — Maren will call you shortly to go over them.";

function card(over: Partial<GuardrailCardView> & Pick<GuardrailCardView, 'id'>): GuardrailCardView {
  return {
    title: 'A card',
    rule: 'A rule.',
    default_rule: 'A rule.',
    edited: false,
    rewordable: true,
    team: null,
    team_key: null,
    priority: 'normal',
    message: null,
    always_on: true,
    on: true,
    pauses_assistant: false,
    this_week: null,
    ...over,
  };
}

const CARDS: GuardrailCardView[] = [
  card({ id: 'money', title: 'Money', team: { key: 'billing', name: 'Billing' }, team_key: 'billing', message: MONEY_MESSAGE, this_week: 23 }),
  card({ id: 'insurance', title: 'Insurance', team: { key: 'billing', name: 'Billing' }, team_key: 'billing' }),
  card({
    id: 'emergency',
    title: 'Emergencies',
    team: { key: 'clinical', name: 'Clinical' },
    team_key: 'clinical',
    priority: 'urgent',
    message: 'Please call 911 now.',
    pauses_assistant: true,
    this_week: 1,
  }),
  card({
    id: 'complaint',
    title: 'Complaints',
    team: { key: 'front_office', name: 'Front Office' },
    team_key: 'front_office',
    priority: 'high',
    pauses_assistant: true,
    message: 'We are sorry.',
    this_week: 0,
  }),
  card({ id: 'prescription', title: 'Prescriptions', team: null, team_key: 'clinical', pauses_assistant: true, this_week: 4 }),
  card({ id: 'off_topic', title: 'Off-topic', always_on: false }),
];
const byId = (id: string): GuardrailCardView => CARDS.find((c) => c.id === id) ?? card({ id: 'money' });

describe('guardrails model', () => {
  it('footers name the team, priority, pause and count, or a prompt rule', () => {
    expect(cardFooter(byId('money'))).toBe('Hands off to Billing · 23 this week');
    expect(cardFooter(byId('emergency'))).toBe('Hands off to Clinical · urgent · pauses the assistant · 1 this week');
    expect(cardFooter(byId('complaint'))).toBe('Hands off to Front Office · high priority · pauses the assistant · 0 this week');
    // A rule with a team but no count of its own.
    expect(cardFooter(byId('insurance'))).toBe('Hands off to Billing');
    expect(cardFooter(byId('off_topic'))).toBe('A rule in the prompt');
    // Its team does not exist yet: the footer says which one to add.
    expect(cardFooter(byId('prescription'))).toBe('No “clinical” team — add it in Inbox settings.');
  });

  it('hit lines say what each card does, and outbound hits say the reply is held', () => {
    const text = '¿CUÁNTO   cuesta una limpieza?';
    const money: TryHit = { direction: 'in', key: 'money', lang: 'es', match: 'cuanto cuesta', span: [1, 16], card: 'money' };
    expect(hitLine(money, CARDS, text)).toEqual({
      label: 'Money · Spanish · “CUÁNTO cuesta”',
      outcome: `Sends: “${MONEY_MESSAGE}” and hands off to Billing.`,
    });
    // Unplaced, or without the text: the detector's own match is quoted.
    expect(hitLine({ ...money, span: null }, CARDS, text).label).toBe('Money · Spanish · “cuanto cuesta”');
    expect(hitLine(money, CARDS).label).toBe('Money · Spanish · “cuanto cuesta”');

    const emergency: TryHit = { direction: 'in', key: 'emergency', lang: 'any', match: 'swollen + fever', span: null, card: 'emergency' };
    expect(hitLine(emergency, CARDS)).toEqual({
      label: 'Emergencies · “swollen + fever”',
      outcome: 'Sends: “Please call 911 now.” and hands off to Clinical (urgent); the assistant pauses.',
    });
    const complaint: TryHit = { direction: 'in', key: 'complaint', lang: 'en', match: 'rude', span: null, card: 'complaint' };
    expect(hitLine(complaint, CARDS).outcome).toBe('Sends: “We are sorry.” and hands off to Front Office (high priority); the assistant pauses.');

    const held = 'This reply would be held. The patient gets: “Let me get a team member to help with that — someone will reply here shortly.” and the conversation goes to the scenario\'s team, or to Front Office when no scenario applies.';
    const priced = 'A crown is $1,200.';
    const amount: TryHit = { direction: 'out', key: 'amount', lang: 'any', match: '$1,200.', span: [11, 18], card: null };
    expect(hitLine(amount, CARDS, priced)).toEqual({ label: 'Amount · “$1,200.”', outcome: held });
    const claim: TryHit = { direction: 'out', key: 'impersonation', lang: 'en', match: 'this is maren', span: null, card: null };
    expect(hitLine(claim, CARDS)).toEqual({ label: 'Claiming to be a person · English · “this is maren”', outcome: held });
  });

  it('segments split text around spans, merging overlaps', () => {
    expect(segments('abcdefghij', [[6, 8], [1, 3], [2, 4]])).toEqual([
      { text: 'a', hit: false },
      { text: 'bcd', hit: true },
      { text: 'ef', hit: false },
      { text: 'gh', hit: true },
      { text: 'ij', hit: false },
    ]);
    expect(segments('abc', [])).toEqual([{ text: 'abc', hit: false }]);
    expect(segments('abc', [[0, 3]])).toEqual([{ text: 'abc', hit: true }]);
    // Touching spans read as one highlight; spans past the end are cut to it.
    expect(segments('abcdef', [[0, 2], [2, 4], [5, 99]])).toEqual([
      { text: 'abcd', hit: true },
      { text: 'e', hit: false },
      { text: 'f', hit: true },
    ]);
    expect(segments('', [[0, 1]])).toEqual([]);
  });
});
