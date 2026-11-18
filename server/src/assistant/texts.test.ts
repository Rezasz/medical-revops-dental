import { describe, expect, it } from 'vitest';
import { fixedText, mediaNote } from './texts.js';

describe('fixed texts', () => {
  it('reads as the contract writes them, in English and Spanish', () => {
    expect(fixedText('draft_ack', 'en')).toBe('Thanks — a team member will check this and reply shortly.');
    expect(fixedText('fallback_ack', 'en')).toBe('Thanks for your message — a team member will reply shortly.');
    expect(fixedText('booked', 'en', { label: 'Tue, Nov 17 at 9:00 AM with Dr. Vale' })).toBe("You're booked for Tue, Nov 17 at 9:00 AM with Dr. Vale.");
    expect(fixedText('booked', 'es', { label: 'mar 17 nov a las 9:00 a. m.' })).toBe('Su cita quedó para mar 17 nov a las 9:00 a. m.');
    expect(fixedText('media_ack', 'en', { practice_phone: '(602) 555-0100' })).toBe(
      "Thanks — we can't open photos, files or voice notes here, so a team member will look at it and reply shortly. If it's urgent, call (602) 555-0100; in an emergency, call 911.",
    );
    for (const key of ['draft_ack', 'fallback_ack', 'media_ack'] as const) {
      expect(fixedText(key, 'es', { practice_phone: '(602) 555-0100' })).not.toBe(fixedText(key, 'en', { practice_phone: '(602) 555-0100' }));
    }
    expect(mediaNote({ image: 1, file: 0, voice: 0 })).toBe('Sent 1 photo with no text; the assistant cannot open them.');
    expect(mediaNote({ image: 2, file: 1, voice: 1 })).toBe('Sent 2 photos, 1 file and 1 voice note with no text; the assistant cannot open them.');
  });

  it("the screening's red-flag question and its second asking, word for word in English and Spanish", () => {
    expect(fixedText('screening_red_flags', 'en')).toBe(
      "I'm sorry to hear that. First, to be safe: do you have any of these right now — facial swelling with a fever, swelling that is spreading, heavy bleeding or bleeding that won't stop, or trouble breathing or swallowing? Please reply YES or NO.",
    );
    expect(fixedText('screening_red_flags', 'es')).toBe(
      'Lamento oír eso. Primero, por seguridad: ¿tiene ahora alguno de estos síntomas — la cara hinchada con fiebre, una hinchazón que se extiende, un sangrado fuerte o que no para, o dificultad para respirar o tragar? Por favor, responda SÍ o NO.',
    );
    expect(fixedText('screening_red_flags_again', 'en')).toBe(
      "To be safe, please reply YES if you have any of these right now — facial swelling with a fever, swelling that is spreading, heavy bleeding or bleeding that won't stop, or trouble breathing or swallowing — or NO if you have none of them.",
    );
    expect(fixedText('screening_red_flags_again', 'es')).toBe(
      'Por seguridad, responda SÍ si ahora tiene alguno de estos síntomas — la cara hinchada con fiebre, una hinchazón que se extiende, un sangrado fuerte o que no para, o dificultad para respirar o tragar — o NO si no tiene ninguno.',
    );
  });

  it("the turn's offers, word for word in English and Spanish", () => {
    expect(fixedText('offers', 'en', { list: 'A; B' })).toBe('Which of these times works for you? A; B');
    expect(fixedText('offers', 'es', { list: 'A; B' })).toBe('¿Cuál de estos horarios le queda mejor? A; B');
    expect(fixedText('no_times', 'en')).toBe("I couldn't find an open time for that. A team member will contact you to find one that works.");
    expect(fixedText('no_times', 'es')).toBe('No encontré un horario disponible para eso. Un miembro del equipo se comunicará con usted para encontrar uno que le convenga.');
  });
});
