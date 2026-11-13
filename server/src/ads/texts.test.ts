import { describe, expect, it } from 'vitest';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { adLeadNote, greetingName, SPEED_TO_LEAD, speedToLeadText } from './texts.js';

const PRACTICE = 'Juniper Family Dental';

describe('the speed-to-lead text', () => {
  it('SPEED_TO_LEAD in en and es passes detectOutbound, says virtual assistant and STOP, and fills only the name and practice', () => {
    // The plan's text, word for word.
    expect(SPEED_TO_LEAD.en).toBe(
      "Hi {first_name}, this is {practice}'s virtual assistant — thanks for reaching out! Would you like to book a visit? Reply with a day that suits you. Reply STOP to opt out.",
    );
    for (const lang of ['en', 'es'] as const) {
      const text = speedToLeadText(lang, 'Wren', PRACTICE);
      expect(text, lang).not.toMatch(/[{}]/);
      expect(detectOutbound(text, { humanName: 'Dana' }), lang).toEqual([]);
      expect(text.toLowerCase(), lang).toMatch(lang === 'en' ? /virtual assistant/ : /asistente virtual/);
      expect(text, lang).toContain('STOP');
      expect(text, lang).toContain(PRACTICE);
      expect(text, lang).toContain('Wren');
      expect(text, lang).not.toMatch(/\d/);
    }
    expect(speedToLeadText('en', 'Wren', PRACTICE)).toBe(
      "Hi Wren, this is Juniper Family Dental's virtual assistant — thanks for reaching out! Would you like to book a visit? Reply with a day that suits you. Reply STOP to opt out.",
    );
    // No usable name: the greeting closes up.
    expect(speedToLeadText('en', '', PRACTICE)).toBe(
      "Hi, this is Juniper Family Dental's virtual assistant — thanks for reaching out! Would you like to book a visit? Reply with a day that suits you. Reply STOP to opt out.",
    );
    expect(speedToLeadText('es', '', PRACTICE).startsWith('Hola, ')).toBe(true);
  });

  it("a platform's first name is used only when it reads as one name", () => {
    expect(greetingName('Wren Ashby')).toBe('Wren');
    expect(greetingName("  O'Neal ")).toBe("O'Neal");
    expect(greetingName('José-María')).toBe('José-María');
    for (const bad of ['http://x.example', '<b>Wren</b>', 'Wren!!', '6025550142', '', '   ', 'Dr.']) expect(greetingName(bad), bad).toBe('');
    // The text never carries what the platform sent when it is not a name.
    expect(speedToLeadText('en', greetingName('www.cheap-meds.example'), PRACTICE)).not.toContain('cheap');
  });

  it('the private note names the platform, the name and the message', () => {
    expect(adLeadNote('meta', { first_name: 'Wren', last_name: 'Ashby', message: 'Do you take new patients?' })).toBe(
      'Ad lead · Meta\nFirst name: Wren\nLast name: Ashby\nMessage: Do you take new patients?',
    );
    expect(adLeadNote('google', { first_name: 'Wren' })).toBe('Ad lead · Google Ads\nFirst name: Wren');
  });
});
