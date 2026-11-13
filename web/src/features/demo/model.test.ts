import type { DemoNotice } from '@contracts';
import { describe, expect, it } from 'vitest';
import { DEMO_NOTE_TOOLTIP, dayRange, noteDate, noteText, trailingRange } from './model';

// The demo-data note's pure parts (FD-78). The words are literals of this test, never read from the module.

const NOTICE: DemoNotice = { from: '2026-10-12', to: '2026-11-10', conversations: 1207, calls: 988 };

describe('the demo-data note', () => {
  it("the note's text; nothing for null", () => {
    expect(noteText(NOTICE)).toBe('Includes demo history · Oct 12 – Nov 10');
    expect(noteText({ ...NOTICE, from: '2026-11-09', to: '2026-11-09' })).toBe('Includes demo history · Nov 9');
    expect(noteText(null)).toBeNull();
    expect(DEMO_NOTE_TOOLTIP).toBe('Generated past activity on fictional patients. Reset demo removes it.');
  });

  it('a date is its month and day, whatever the viewer zone', () => {
    expect(noteDate('2026-01-01')).toBe('Jan 1');
    expect(noteDate('2026-12-31')).toBe('Dec 31');
  });

  it('a practice day is the range from its start to the next start; a trailing range ends now', () => {
    // Phoenix keeps UTC-7 all year, so midnight there is 07:00 UTC
    expect(dayRange('2026-11-09')).toEqual({ from: '2026-11-09T07:00:00.000Z', to: '2026-11-10T07:00:00.000Z' });
    expect(dayRange('2026-12-31')).toEqual({ from: '2026-12-31T07:00:00.000Z', to: '2027-01-01T07:00:00.000Z' });
    const now = Date.parse('2026-11-10T17:00:00.000Z');
    expect(trailingRange(now, 30)).toEqual({ from: '2026-10-11T17:00:00.000Z', to: '2026-11-10T17:00:00.000Z' });
    expect(trailingRange(now, 7)).toEqual({ from: '2026-11-03T17:00:00.000Z', to: '2026-11-10T17:00:00.000Z' });
  });
});
