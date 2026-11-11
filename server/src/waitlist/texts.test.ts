import { describe, expect, it } from 'vitest';
import { slotLabel } from '../actions/slots.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import { FILL_TEXT_KEYS, fillText } from './texts.js';

// An invented provider and two times: one in the morning, one at one o'clock (Spanish says "a la una").
const MORNING = { date: '2026-11-11', start: '09:30' };
const ONE = { date: '2026-11-12', start: '13:00' };

describe('cancellation fill texts', () => {
  it('every text passes detectOutbound in both languages, with and without a provider in the label', () => {
    for (const lang of ['en', 'es'] as const) {
      for (const key of FILL_TEXT_KEYS) {
        for (const label of [slotLabel(MORNING, 'Dr. Vale', lang), slotLabel(ONE, '', lang)]) {
          const text = fillText(key, lang, { label });
          expect(detectOutbound(text, { humanName: DEFAULT_ASSISTANT_SETTINGS.human_name }), `${key} ${lang}`).toEqual([]);
          expect(text, `${key} ${lang}`).not.toMatch(/\{|\}|\.\.|\s{2}/);
        }
      }
    }
  });

  it('the offer and the booking say the label; a Spanish label ending in "p. m." keeps one full stop', () => {
    expect(fillText('OFFER', 'en', { label: slotLabel(MORNING, 'Dr. Vale') })).toBe('An earlier time opened: Wed, Nov 11 at 9:30 AM with Dr. Vale. Reply YES to take it.');
    expect(fillText('BOOKED', 'en', { label: slotLabel(MORNING, '') })).toBe("You're booked for Wed, Nov 11 at 9:30 AM.");
    expect(fillText('OFFER', 'es', { label: slotLabel(ONE, '', 'es') })).toBe('Se abrió un horario más pronto: jue 12 nov a la 1:00 p. m. Responda SÍ para tomarlo.');
    expect(fillText('BOOKED', 'es', { label: slotLabel(ONE, '', 'es') })).toBe('Su cita quedó para jue 12 nov a la 1:00 p. m.');
    expect(fillText('DECLINED', 'es')).toBe('Está bien — sigue en nuestra lista.');
  });
});
