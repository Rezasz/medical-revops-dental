import type { PlaygroundTurn, TurnStep } from '@contracts';
import { describe, expect, it } from 'vitest';
import { knowledgeDocs, summarize, timeline, traceHeader } from './trace';

const step = (kind: TurnStep['kind'], detail: unknown, at_ms = 0): TurnStep => ({ at_ms, kind, detail });
const NO_FLAGS = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };

describe('playground trace', () => {
  it('each step kind summarizes in one line', () => {
    const ctx = { patientName: 'Jane Doe' };
    const cases: [TurnStep, string][] = [
      [step('identified', { tier: 'verified', input_to: null }), 'Identified as Jane Doe · verified'],
      [step('identified', { tier: 'unknown', input_to: null }), 'No patient on file · unknown'],
      [step('identified', { tier: 'unverified', identify: false, input_to: null }), 'Not identified · assistant off'],
      [step('guard_in', { key: 'money', via: 'code', lang: 'en', match: 'how much' }), 'money · code · en'],
      [step('responder', { key: 'waitlist_offer', detail: {} }), 'waitlist_offer answered'],
      [step('classified', { scenario_key: 'book_visit', confidence: 'high', language: 'en', reason: 'Asks to book', flags: NO_FLAGS, summary: '' }), 'book_visit · high · en'],
      [step('classified', { scenario_key: null, confidence: 'low', language: 'es', reason: '', flags: { ...NO_FLAGS, money: true }, summary: '' }), 'No scenario · low · es · flags: money'],
      [step('classified', { error: 'ClassifyError' }), 'Classifier failed · ClassifyError'],
      [step('policy', { policy: 'auto', scenario_key: 'book_visit', via: 'classifier' }), 'auto · book_visit · via classifier'],
      [step('policy', { skipped: 'paused' }), 'Skipped · paused'],
      [step('policy', { opt_out: 'record', channel: 'sms' }), 'Opt-out recorded · sms'],
      [step('policy', { opt_in: 'record', channel: 'sms' }), 'Opt-in recorded · sms'],
      [step('policy', { language: 'other', policy: 'human', via: 'language' }), 'human · language other'],
      [step('policy', { media_only: true, ack: true }), 'Media only'],
      [step('action', { name: 'find_slots', dry_run: true, args: { type: 'prophy' }, result: { ok: true, value: { options: [1, 2, 3] } }, ms: 12 }), 'find_slots → 3 options'],
      [step('action', { name: 'find_slots', dry_run: true, args: {}, result: { ok: true, value: { options: [1] } }, ms: 9 }), 'find_slots → 1 option'],
      [step('action', { name: 'book_slot', dry_run: true, args: {}, result: { ok: true, value: { booked: { label: 'Thu Nov 12, 9:00 AM' } } }, ms: 20 }), 'book_slot → booked Thu Nov 12, 9:00 AM'],
      [step('action', { name: 'cancel_visit', dry_run: true, args: {}, result: { ok: false, error: 'not_found' }, ms: 4 }), 'cancel_visit → not_found'],
      [step('action', { name: 'add_note', dry_run: true, args: {}, result: { ok: true, value: {} }, ms: 2 }), 'add_note → ok'],
      [step('action', { name: 'unknown', refused: 'not_offered' }), 'unknown · refused (not_offered)'],
      [step('completion', { action: 'book_slot', picked: true }), 'Picked an offered time → book_slot'],
      [step('reply', { text: 'Hi there!\n\nI have a few times this week.', source: 'model' }), 'model · Hi there! I have a few times this week.'],
      [step('reply', { text: 'x'.repeat(200), source: 'model' }), `model · ${'x'.repeat(79)}…`],
      [step('reply', { text: 'Draft text', source: 'model', draft: true, proposed: [{ name: 'book_slot', label: null }] }), 'Draft for staff · 1 proposed action'],
      [step('reply', { dropped: 'staff_message' }), 'Dropped · staff wrote first'],
      [step('guard_out', { hits: [], flags: { price: false }, unreadable: false, media: false, claim: false, blocked: false }), 'Clean'],
      [step('guard_out', { hits: [{ key: 'price', lang: 'en', match: '$90' }], flags: { diagnosis: true, price: false }, blocked: true }), 'Blocked · price, diagnosis'],
      [step('gate', { outcome: 'dry_run' }), 'Dry run · not sent'],
      [step('gate', { outcome: 'dry_run', confirms: 'opt_out' }), 'Dry run · not sent · confirms opt_out'],
      [step('gate', { outcome: 'sent', message_id: 4 }), 'sent'],
      [step('handoff', { team: 'billing', priority: 'normal', paused: true, message: 'money_holding', via: 'card:money' }), 'money · Billing · paused'],
      [step('handoff', { team: 'front_office', priority: 'normal', paused: false, message: 'draft_ack', via: 'classifier' }), 'classifier · Front office · not paused'],
      [step('error', { error: 'TurnError' }), 'Error · TurnError'],
      // A detail this page does not know still makes a line.
      [step('policy', null), 'Policy'],
    ];
    for (const [s, line] of cases) {
      const got = summarize(s, ctx);
      expect(got, s.kind).toBe(line);
      expect(got, s.kind).not.toMatch(/\n/);
    }
    // Without a patient, a verified tier still reads plainly.
    expect(summarize(step('identified', { tier: 'verified' }), { patientName: null })).toBe('Identified · verified');
  });

  it("latency bars run from each step to the next, and the last to the turn's end", () => {
    const rows = timeline({ latency_ms: 50, steps: [step('identified', {}, 0), step('classified', {}, 5), step('reply', {}, 30)] });
    expect(rows.map((r) => [r.from_ms, r.to_ms, r.start_pct, r.width_pct])).toEqual([
      [0, 5, 0, 10],
      [5, 30, 10, 50],
      [30, 50, 60, 40],
    ]);
    // A turn that reports less than its last step ends at that step; an instant turn draws no bars and no NaN.
    expect(timeline({ latency_ms: 10, steps: [step('identified', {}, 0), step('gate', {}, 20)] }).map((r) => [r.to_ms, r.width_pct])).toEqual([
      [20, 100],
      [20, 0],
    ]);
    expect(timeline({ latency_ms: 0, steps: [step('identified', {}, 0), step('gate', {}, 0)] }).map((r) => [r.start_pct, r.width_pct])).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(timeline({ latency_ms: 0, steps: [] })).toEqual([]);
  });

  it('the header reads the outcome, the matched scenario with its reason, the policy and language, latency and tokens', () => {
    const turn: PlaygroundTurn = {
      id: 3,
      outcome: 'replied',
      scenario_key: 'book_visit',
      steps: [
        step('identified', { tier: 'verified' }),
        step('classified', { scenario_key: 'book_visit', confidence: 'high', language: 'en', reason: 'Asks to book', flags: NO_FLAGS, summary: '' }, 4),
        step('policy', { policy: 'auto', scenario_key: 'book_visit', via: 'classifier' }, 6),
      ],
      tokens_in: 500,
      tokens_out: 100,
      latency_ms: 1234,
    };
    expect(traceHeader(turn, { book_visit: 'Book a visit' })).toEqual({
      outcome: 'replied',
      scenario: 'Book a visit',
      confidence: 'high',
      reason: 'Asks to book',
      policy: 'auto',
      language: 'en',
      latency: '1.2 s',
      tokens: '500 in · 100 out',
    });
    const card: PlaygroundTurn = { ...turn, outcome: 'handed_off', scenario_key: null, steps: [step('guard_in', { key: 'money', via: 'code', lang: 'en' })], tokens_in: null, tokens_out: null, latency_ms: 42 };
    // No scenario matched, but a card did: the header names the card instead of saying nothing matched.
    expect(traceHeader(card, {})).toEqual({ outcome: 'handed_off', scenario: 'Guardrail · money', confidence: null, reason: null, policy: null, language: null, latency: '42 ms', tokens: null });
    // Neither a scenario nor a card: nothing matched.
    expect(traceHeader({ ...card, steps: [step('identified', {})] }, {}).scenario).toBeNull();
  });

  it('a hold_slot step reads the held time, and says when it was a dry run', () => {
    const ctx = { patientName: null };
    const hold = (result: unknown) => step('action', { name: 'hold_slot', dry_run: true, args: { slot_id: 's1' }, result, ms: 14 });
    // holdAction.ts answers { held: { label, expires_at? }, dry_run? }.
    expect(summarize(hold({ ok: true, value: { held: { label: 'Thu Nov 19, 9:00 AM' }, dry_run: true } }), ctx)).toBe('hold_slot → held Thu Nov 19, 9:00 AM · dry run');
    expect(summarize(hold({ ok: true, value: { held: { label: 'Thu Nov 19, 9:00 AM', expires_at: '2026-11-19T15:10:00.000Z' } } }), ctx)).toBe('hold_slot → held Thu Nov 19, 9:00 AM');
    // Refusals and failures keep today's lines.
    expect(summarize(hold({ ok: false, error: 'slot_taken' }), ctx)).toBe('hold_slot → slot_taken');
    expect(summarize(step('action', { name: 'hold_slot', refused: 'not_allowed' }), ctx)).toBe('hold_slot · refused (not_allowed)');
    // A held value without a label still makes a line.
    expect(summarize(hold({ ok: true, value: { held: {} } }), ctx)).toBe('hold_slot → ok');
  });

  it('a knowledge lookup names its documents, or says no passages', () => {
    const ctx = { patientName: null };
    const passage = '<practice_document>\nParking\nBehind the building.\n</practice_document>';
    const lookup = (result: unknown) => step('action', { name: 'knowledge_lookup', dry_run: false, args: { query: 14 }, result, ms: 3 });
    const hit = lookup({
      ok: true,
      value: {
        results: [
          { doc_id: 3, title: 'After-care: extractions', out_of_date: false, passage },
          { doc_id: 3, title: 'After-care: extractions', out_of_date: false, passage },
          { doc_id: 1, title: 'Location and parking', out_of_date: true, passage },
        ],
      },
    });
    expect(summarize(hit, ctx)).toBe('knowledge_lookup → After-care: extractions, Location and parking');
    expect(knowledgeDocs(hit)).toEqual([
      { id: 3, title: 'After-care: extractions' },
      { id: 1, title: 'Location and parking' },
    ]);

    const none = lookup({ ok: true, value: { results: [], hint: 'Nothing matched.' } });
    expect(summarize(none, ctx)).toBe('knowledge_lookup → no passages');
    expect(knowledgeDocs(none)).toEqual([]);
    expect(summarize(lookup({ ok: false, error: 'not_allowed', hint: 'x' }), ctx)).toBe('knowledge_lookup → not_allowed');

    // Unexpected detail still makes a line, never an error.
    for (const odd of [{ ok: true, value: { results: 'x' } }, { ok: true, value: null }, { ok: true, value: { results: [null, 7, { doc_id: 'x' }, { title: 'No id' }] } }]) {
      expect(summarize(lookup(odd), ctx)).toBe('knowledge_lookup → no passages');
      expect(knowledgeDocs(lookup(odd))).toEqual([]);
    }
    expect(knowledgeDocs(step('reply', { text: 'Hi', source: 'model' }))).toEqual([]);
    expect(knowledgeDocs(step('action', { name: 'find_slots', result: { ok: true, value: { results: [{ doc_id: 1, title: 'x' }] } } }))).toEqual([]);
    expect(knowledgeDocs(step('action', null))).toEqual([]);
  });
});
