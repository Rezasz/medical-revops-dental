import { describe, expect, it } from 'vitest';
import type { Cite } from '../contracts.js';
import { citeKey, numberGuard, toSegments } from './cite.js';

const MARIBEL: Cite = { kind: 'patient', id: 'pat_0042', label: 'Maribel Quenby', href: '/patients/pat_0042' };
const THREAD: Cite = { kind: 'conversation', id: '17', label: 'Odile Brack', href: '/inbox/17' };
const RECALL: Cite = { kind: 'workflow', id: 'recall_1', label: 'Recall', href: '/workflows/recall_1' };
const HOURS: Cite = { kind: 'scenario', id: 'hours', label: 'Hours and FAQ', href: '/assistant/scenarios/hours' };
const allowed = new Map([MARIBEL, THREAD, RECALL, HOURS].map((c) => [citeKey(c), c]));

describe('toSegments', () => {
  it('only cites a tool returned survive; labels come from the map', () => {
    expect(citeKey(MARIBEL)).toBe('p:pat_0042');
    expect(citeKey(THREAD)).toBe('c:17');
    expect(citeKey(RECALL)).toBe('w:recall_1');
    expect(citeKey(HOURS)).toBe('s:hours');

    // All four kinds survive when a tool returned them, and the label and link are ours, not the model's.
    expect(toSegments('See [[p:pat_0042]], [[c:17]], [[w:recall_1]] and [[s:hours]].', allowed)).toEqual([
      { text: 'See ' },
      { cite: MARIBEL },
      { text: ', ' },
      { cite: THREAD },
      { text: ', ' },
      { cite: RECALL },
      { text: ' and ' },
      { cite: HOURS },
      { text: '.' },
    ]);

    // An id no tool of this ask returned is dropped: no chip, no raw markup. A right id under the wrong kind is another id.
    const dropped = toSegments('Maribel [[p:pat_9999]] and [[c:pat_0042]] and [[p:17]] wait.', allowed);
    expect(dropped.some((s) => 'cite' in s)).toBe(false);
    expect(dropped.map((s) => ('text' in s ? s.text : '')).join('')).toBe('Maribel  and  and  wait.');

    // The model's own words never become a label: a cite carries only what the map holds.
    const seg = toSegments('[[p:pat_0042]]', allowed);
    expect(seg).toEqual([{ cite: MARIBEL }]);
    expect(toSegments('[[p:pat_0042|Dr. Fake Name]] [[p:pat_0042 href=/evil]]', allowed).some((s) => 'cite' in s)).toBe(false);

    // Plain text with no cites is one segment; empty text is none.
    expect(toSegments('Nothing waiting.', allowed)).toEqual([{ text: 'Nothing waiting.' }]);
    expect(toSegments('', allowed)).toEqual([]);
    // With nothing allowed every cite is dropped.
    expect(toSegments('Hi [[p:pat_0042]].', new Map())).toEqual([{ text: 'Hi .' }]);
  });
});

describe('numberGuard', () => {
  const data = [{ waiting: 3, at_risk: 1, open_time_minutes: 130, rows: [{ id: '12', minutes_left: 45, title: 'Odile', reason: '2h 10m open' }], day: '2026-11-12' }];

  it('the number guard passes counts in the data, ignores times and dates, and fails an invented count', () => {
    expect(numberGuard('3 are waiting and 1 is at risk.', data)).toBe(true);
    expect(numberGuard('Odile has 45 minutes left.', data)).toBe(true);
    expect(numberGuard('130 minutes are open, about 2h 10m.', data)).toBe(true);
    expect(numberGuard('Nobody is waiting and there is nothing to add.', data)).toBe(true);

    // An invented count fails, whatever else is right.
    expect(numberGuard('7 are waiting.', data)).toBe(false);
    expect(numberGuard('3 are waiting and 8 are at risk.', data)).toBe(false);
    expect(numberGuard('There are 12 patients.', data)).toBe(false);

    // Times, dates and percentages' digits are not counts.
    expect(numberGuard('The visit is at 9:00 AM on Thu, Nov 12, and 3 are waiting.', data)).toBe(true);
    expect(numberGuard('Booked for 11:45 pm, 2026-11-12, 12 Nov, Nov 12th or 11/12; 3 are waiting.', data)).toBe(true);
    expect(numberGuard('It opens at 8 AM and closes at 5 PM; 3 are waiting.', data)).toBe(true);
    expect(numberGuard('About 40% are confirmed; 3 are waiting.', data)).toBe(true);
    expect(numberGuard('In 2026, 3 are waiting.', data)).toBe(true);

    // A digit inside an id is not a count, in the prose or in the data.
    expect(numberGuard('See [[p:pat_0042]] and [[c:17]]; 3 are waiting.', data)).toBe(true);
    expect(numberGuard('Ticket pat_0042 is waiting.', data)).toBe(true);
    expect(numberGuard('12 are waiting.', data)).toBe(false);
    expect(numberGuard('A time of 9:00 does not make 7 true.', data)).toBe(false);

    // Counts are read from every tool result of the ask, from numbers and from the numbers in their text.
    expect(numberGuard('3 and 9 are waiting.', [...data, { total: 9 }])).toBe(true);
    expect(numberGuard('9 are waiting.', [])).toBe(false);
    expect(numberGuard('Nothing is waiting.', [])).toBe(true);
    // Thousands and decimals are one number, not two.
    expect(numberGuard('1,200 patients.', [{ n: 1200 }])).toBe(true);
    expect(numberGuard('1,200 patients.', [])).toBe(false);
    expect(numberGuard('2.5 hours open.', [])).toBe(true);
  });
});
