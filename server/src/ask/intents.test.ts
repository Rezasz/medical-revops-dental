import { describe, expect, it } from 'vitest';
import { ASK_SUGGESTIONS } from '../contracts.js';
import { matchIntent } from './intents.js';

// Pure: the chips and the plain phrasings run a tool with no model choosing it (spec §6.6).
describe('matchIntent', () => {
  it('chips and plain phrasings map to their tool; anything else to null', () => {
    // Every chip maps to a tool; none is left without one.
    const chips = Object.fromEntries(ASK_SUGGESTIONS.map((s) => [s.label, matchIntent(s.question)?.tool ?? null]));
    expect(chips).toEqual({ 'Summarize today': 'today_summary', 'Who is waiting?': 'who_is_waiting', "What's in the huddle?": 'huddle', 'Find a patient': 'find_patients', 'Text the waitlist': 'propose_text_waitlist' });

    // Plain phrasings, any case, with or without punctuation.
    for (const q of ['summarize today', 'Summarise today.', 'summarize my day', 'give me a summary of today', "how's today going"]) expect(matchIntent(q)?.tool, q).toBe('today_summary');
    for (const q of ["who's waiting", 'WHO IS WAITING?', 'who is waiting for a reply', 'who needs a reply', 'who needs a person']) expect(matchIntent(q)?.tool, q).toBe('who_is_waiting');
    for (const q of ["what's in the huddle", 'what is in the huddle?', 'show me the huddle', 'morning huddle', 'the huddle']) expect(matchIntent(q)?.tool, q).toBe('huddle');
    for (const q of ['how are my workflows doing', 'How are the workflows doing?', 'workflow status']) expect(matchIntent(q), q).toEqual({ tool: 'workflow_status', input: {} });

    // FD-60: the chip and its plain phrasings make the waitlist proposal, with no input: code picks every recipient.
    for (const q of ['Text the waitlist', 'text the waitlist.', 'TEXT WAITLIST', 'text waitlist patients', 'Text the waitlist patients!']) {
      expect(matchIntent(q), q).toEqual({ tool: 'propose_text_waitlist', input: {} });
    }
    for (const q of ['text the waitlist about Friday', 'text Maribel', 'text everyone on the waitlist tomorrow']) expect(matchIntent(q), q).toBeNull();

    // "find …" carries what follows as the query; the bare chip carries none.
    expect(matchIntent('Find Maribel Quenby')).toEqual({ tool: 'find_patients', input: { query: 'Maribel Quenby' } });
    expect(matchIntent('find patient 555-0142')).toEqual({ tool: 'find_patients', input: { query: '555-0142' } });
    expect(matchIntent('look up Odile')).toEqual({ tool: 'find_patients', input: { query: 'Odile' } });
    expect(matchIntent('Find a patient')).toEqual({ tool: 'find_patients', input: { query: '' } });

    // A free question is the model's to route, never a tool's.
    for (const q of [
      'which patients are overdue for recall',
      'how many patients did we book last week',
      'find out why Maribel was upset',
      'find times for Odile next week',
      'find me the patient who called about a crown yesterday afternoon',
      'is the huddle ready and who is on it, and what should I tell the doctor',
      'summarize the conversation with Odile',
      'who is waiting longest and why',
      'hello',
      '',
      '   ',
    ]) {
      expect(matchIntent(q), q).toBeNull();
    }
  });
});
