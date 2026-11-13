import { describe, expect, it } from 'vitest';
import { plainReply } from './plain.js';

// The labels are written here as literals, in the shape slotLabel gives them; the rerun's reply listed three of them.
const A = 'Wednesday, November 11 at 9:00 AM with Quinn Reyes';
const B = 'Wednesday, November 11 at 1:00 PM with Quinn Reyes';
const C = 'Thursday, November 12 at 10:30 AM with Mara Lindqvist';

describe('plainReply', () => {
  it('a `*` list becomes dashes', () => {
    // The rerun's shape: a question, a blank line, then three `*   <label>` lines.
    const model = `Which time works best for you?\n\n*   ${A}\n*   ${B}\n*   ${C}`;
    expect(plainReply(model)).toBe(`Which time works best for you?\n\n- ${A}\n- ${B}\n- ${C}`);
    // Any indentation is dropped, tabs too, and a bare mark and one space is enough.
    expect(plainReply('Options:\n  * one\n\t*\ttwo\n* three')).toBe('Options:\n- one\n- two\n- three');
    // A bolded label on a starred line goes through both rules.
    expect(plainReply(`* **${A}**\n* **${B}**`)).toBe(`- ${A}\n- ${B}`);
  });

  it('`**` pairs are removed', () => {
    expect(plainReply('I\'m **Quinn** from the front desk.')).toBe("I'm Quinn from the front desk.");
    expect(plainReply('**Tuesday** or **Thursday at 2:00 PM**?')).toBe('Tuesday or Thursday at 2:00 PM?');
    // Paired from the left, shortest first, line by line.
    expect(plainReply('**a** b **c**\n**d**')).toBe('a b c\nd');
    expect(plainReply('**a **b** c**')).toBe('a **b c**');
    // A single mark inside a pair stays.
    expect(plainReply('**a*b**')).toBe('a*b');
  });

  it('everything else is left as written', () => {
    const same = [
      '1. Tuesday at 9:00 AM\n2. Thursday at 2:00 PM',
      '- Tuesday at 9:00 AM\n- Thursday at 2:00 PM',
      'Reply *YES* to confirm.',
      'Reply *YES*\n  *NO*',
      'Use my_file_name or a_b.',
      'See https://example.com/a__b__c?x=1 for details.',
      'Call us at +1 602 555 0100.',
      'What is 5 * 3?',
      '5 * 3 = 15',
      'An unpaired ** stays.',
      'Two ** marks ** with spaces inside stay.',
      '**unclosed and more text',
      'No closing **space **',
      '****',
      'Hello there!\n\nSee you soon 😀',
      '',
    ];
    for (const text of same) expect(plainReply(text), text).toBe(text);
    // An unpaired mark stays beside a pair that is removed.
    expect(plainReply('A ** b and **c**')).toBe('A ** b and c');
  });

  it('a text with no marks is returned unchanged', () => {
    const plain = 'We have Tuesday at 9:00 AM.\r\nWould that work?';
    expect(plainReply(plain)).toBe(plain);
  });
});
