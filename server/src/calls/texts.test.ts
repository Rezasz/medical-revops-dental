import { describe, expect, it } from 'vitest';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { CALL_LINES, callLine, type CallLineKey } from './texts.js';

// FD-64's own lines. Invented names: the human contact "Dana", a practice and its number.
const vars = { humanName: 'Dana', practiceName: 'Juniper Family Dental', practicePhone: '(602) 555-0100' };

describe('call lines', () => {
  it('each line, filled, passes detectOutbound in English and Spanish', () => {
    for (const key of Object.keys(CALL_LINES) as CallLineKey[]) {
      for (const lang of ['en', 'es'] as const) {
        const text = callLine(key, lang, { ...vars, firstName: 'Wren' });
        expect(text).not.toMatch(/[{}]/);
        expect(detectOutbound(text, { humanName: 'Dana' }), `${key}/${lang}`).toEqual([]);
      }
    }
  });

  it('decision 5 and the contract word for word; the voicemail line names nobody when no patient is linked', () => {
    expect(callLine('callback', 'en', vars)).toBe('Dana will call you back as soon as possible. Goodbye.');
    expect(callLine('callback', 'es', vars)).toBe('Dana le devolverá la llamada lo antes posible. Adiós.');
    expect(callLine('goodbye_outbound', 'en', vars)).toBe('Thanks for your time. Goodbye.');
    expect(callLine('goodbye_outbound', 'es', vars)).toBe('Gracias por su tiempo. Adiós.');
    expect(callLine('goodbye', 'en', vars)).toBe('Thanks for calling Juniper Family Dental. Goodbye.');
    expect(callLine('closed', 'en', vars)).toBe("We're closed right now, so the team will call you back when we open. Goodbye.");
    expect(callLine('transfer', 'en', vars)).toBe("One moment — I'm transferring you to our front desk.");
    expect(callLine('opt_out', 'en', vars)).toBe("Got it — we won't call this number again. You can still call us any time. Goodbye.");
    expect(callLine('voicemail', 'en', { ...vars, firstName: 'Wren' })).toBe(
      'Hi, this is the virtual assistant at Juniper Family Dental with a message for Wren. Please call us back at (602) 555-0100. Thank you.',
    );
    expect(callLine('voicemail', 'en', { ...vars, firstName: null })).toBe(
      'Hi, this is the virtual assistant at Juniper Family Dental with a message. Please call us back at (602) 555-0100. Thank you.',
    );
    // No human contact set yet: never "— will call you".
    expect(callLine('callback', 'en', { ...vars, humanName: ' ' })).toBe('Our team will call you back as soon as possible. Goodbye.');
  });
});
