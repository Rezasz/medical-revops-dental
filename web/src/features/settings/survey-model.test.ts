import { describe, expect, it } from 'vitest';
import { satisfactionText } from '../reports/model';
import { answeredLine, DELAY_OPTIONS, delayLabel, delayOptionsFor, satisfactionTitle, surveyHint } from './survey-model';

describe('the survey card and the satisfaction column', () => {
  it('delay labels; the column\'s text with and without answers', () => {
    // the four delays the card offers, in minutes
    expect(DELAY_OPTIONS).toEqual([
      { value: 15, label: '15 min' },
      { value: 60, label: '1 h' },
      { value: 240, label: '4 h' },
      { value: 1440, label: 'Next day' },
    ]);
    expect(delayLabel(60)).toBe('1 h');
    expect(delayLabel(1440)).toBe('Next day');
    // a stored delay the card does not offer is still shown, in minutes, and kept in the list
    expect(delayLabel(90)).toBe('90 min');
    expect(delayOptionsFor(90).map((o) => o.value)).toEqual([15, 60, 90, 240, 1440]);
    expect(delayOptionsFor(60)).toEqual(DELAY_OPTIONS);

    // the cell's text is FD-79's: the average to one place, a dash with no answers
    expect(satisfactionText({ average: 4.6, answers: 38 })).toBe('4.6');
    expect(satisfactionText(null)).toBe('—');
    // its tooltip counts the answers
    expect(satisfactionTitle({ average: 4.6, answers: 38 })).toBe('38 answers');
    expect(satisfactionTitle({ average: 5, answers: 1 })).toBe('1 answer');
    expect(satisfactionTitle(null)).toBe('No answers in this range');
    expect(satisfactionTitle({ average: 0, answers: 0 })).toBe('No answers in this range');

    expect(answeredLine(12)).toBe('12 answers in the last 30 days');
    expect(answeredLine(1)).toBe('1 answer in the last 30 days');
    expect(answeredLine(0)).toBe('0 answers in the last 30 days');

    // the link under the table: an admin with the survey off, and no one else
    expect(surveyHint({ role: 'admin', enabled: false })).toBe(true);
    expect(surveyHint({ role: 'admin', enabled: true })).toBe(false);
    expect(surveyHint({ role: 'staff', enabled: false })).toBe(false);
    // a read that has not come back, or failed, shows nothing
    expect(surveyHint({ role: 'admin', enabled: null })).toBe(false);
  });
});
