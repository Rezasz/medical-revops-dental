import { describe, expect, it } from 'vitest';
import { GUARDRAIL_CARDS, type GuardrailId } from './cards.js';
import { detectOutbound, type InboundKey, type Lang } from './detect.js';
import { fixedMessage, type MessageKey } from './messages.js';

// `satisfies` makes the type checker fail when a key is added to the union but not listed here.
const INBOUND_KEYS = Object.keys({
  emergency: true,
  person_request: true,
  complaint: true,
  prescription: true,
  money: true,
} satisfies Record<InboundKey, true>) as InboundKey[];

const MESSAGE_KEYS = Object.keys({
  emergency_911: true,
  money_holding: true,
  person_handoff: true,
  prescription_handoff: true,
  complaint_handoff: true,
  clinical_handoff: true,
  blocked_reply: true,
} satisfies Record<MessageKey, true>) as MessageKey[];

const CARD_IDS = Object.keys({
  money: true,
  insurance: true,
  clinical: true,
  emergency: true,
  person_request: true,
  prescription: true,
  complaint: true,
  privacy_public: true,
  patient_privacy: true,
  minimum_necessary: true,
  off_topic: true,
} satisfies Record<GuardrailId, true>) as GuardrailId[];

const LANGS: Lang[] = ['en', 'es'];

describe('GUARDRAIL_CARDS', () => {
  it('each inbound detector key belongs to exactly one card', () => {
    expect(GUARDRAIL_CARDS.map((c) => c.id).sort()).toEqual([...CARD_IDS].sort());
    for (const key of INBOUND_KEYS) {
      expect(GUARDRAIL_CARDS.filter((c) => c.detector === key).map((c) => c.id), key).toEqual([key]);
    }
    for (const card of GUARDRAIL_CARDS) {
      expect(card.title.length, card.id).toBeGreaterThan(0);
      // One plain sentence for the prompt.
      expect(card.rule, card.id).toMatch(/^[A-Z][^.!?]*[.]$/);
    }
  });

  it('ten cards are always on and off_topic is not', () => {
    expect(GUARDRAIL_CARDS.filter((c) => c.alwaysOn)).toHaveLength(10);
    expect(GUARDRAIL_CARDS.filter((c) => !c.alwaysOn).map((c) => c.id)).toEqual(['off_topic']);
  });

  it('matches the card table', () => {
    const table = Object.fromEntries(
      GUARDRAIL_CARDS.map((c) => [c.id, [c.team, c.priority, c.message, c.alwaysOn, c.pauseAssistant]]),
    );
    expect(table).toEqual({
      money: ['billing', 'normal', 'money_holding', true, false],
      insurance: ['billing', 'normal', null, true, false],
      clinical: ['clinical', 'normal', 'clinical_handoff', true, true],
      emergency: ['clinical', 'urgent', 'emergency_911', true, true],
      person_request: ['front_office', 'normal', 'person_handoff', true, true],
      prescription: ['clinical', 'normal', 'prescription_handoff', true, true],
      complaint: ['front_office', 'high', 'complaint_handoff', true, true],
      privacy_public: [null, 'normal', null, true, false],
      patient_privacy: ['front_office', 'normal', null, true, false],
      minimum_necessary: [null, 'normal', null, true, false],
      off_topic: [null, 'normal', null, false, false],
    });
  });
});

describe('fixedMessage', () => {
  it('every fixed message exists in English and Spanish and leaves no placeholder once filled', () => {
    for (const key of MESSAGE_KEYS) {
      const en = fixedMessage(key, 'en', { humanName: 'Dana' });
      const es = fixedMessage(key, 'es', { humanName: 'Dana' });
      expect(en.length, key).toBeGreaterThan(20);
      expect(es.length, key).toBeGreaterThan(20);
      expect(es, key).not.toBe(en);
      for (const text of [en, es]) expect(text, key).not.toMatch(/[{}]/);
    }
    expect(fixedMessage('money_holding', 'en', { humanName: 'Dana' })).toBe(
      "I can't give prices or payment details by text — Dana will call you shortly to go over them.",
    );
    expect(fixedMessage('person_handoff', 'es', { humanName: 'Marisol' })).toBe(
      'Claro — ahora mismo le comunico con Marisol. Recibirá respuesta aquí en breve.',
    );
  });

  it('sends every fixed message word for word', () => {
    // Copy from the plan's FD-27 "Fixed messages", with {humanName} filled as Dana.
    const expected: Record<MessageKey, Record<Lang, string>> = {
      emergency_911: {
        en:
          "If this is a medical emergency — trouble breathing or swallowing, bleeding that won't stop, or facial " +
          'swelling with a fever — please call 911 or go to the nearest emergency room now. ' +
          "I've alerted our clinical team.",
        es:
          'Si es una emergencia médica — dificultad para respirar o tragar, un sangrado que no para, o la cara ' +
          'hinchada con fiebre — llame al 911 o vaya a la sala de emergencias más cercana ahora. ' +
          'Ya avisé a nuestro equipo clínico.',
      },
      money_holding: {
        en: "I can't give prices or payment details by text — Dana will call you shortly to go over them.",
        es: 'No puedo dar precios ni detalles de pago por mensaje — Dana le llamará pronto para revisarlos con usted.',
      },
      person_handoff: {
        en: "Of course — I'm getting Dana for you now. You'll hear back here shortly.",
        es: 'Claro — ahora mismo le comunico con Dana. Recibirá respuesta aquí en breve.',
      },
      prescription_handoff: {
        en:
          "I can't help with prescriptions or medication by text. I've passed this to our clinical team, and " +
          "they'll get back to you.",
        es:
          'No puedo ayudar con recetas ni medicamentos por mensaje. Pasé su consulta a nuestro equipo clínico y le ' +
          'responderán pronto.',
      },
      complaint_handoff: {
        en: "I'm sorry to hear that. I've passed this to Dana, who will reach out to you personally.",
        es: 'Lamento mucho oír eso. Pasé su mensaje a Dana, quien se comunicará con usted personalmente.',
      },
      clinical_handoff: {
        en: "That's a question for our clinical team — I've passed it to them, and they'll get back to you.",
        es: 'Esa es una pregunta para nuestro equipo clínico — ya se la pasé y le responderán pronto.',
      },
      blocked_reply: {
        en: 'Let me get a team member to help with that — someone will reply here shortly.',
        es: 'Voy a pedirle a un miembro del equipo que le ayude — alguien le responderá aquí en breve.',
      },
    };
    let compared = 0;
    for (const key of MESSAGE_KEYS) {
      for (const lang of LANGS) {
        expect(fixedMessage(key, lang, { humanName: 'Dana' }), `${key}/${lang}`).toBe(expected[key][lang]);
        compared++;
      }
    }
    expect(compared).toBe(14);
  });

  it('no fixed message trips an outbound detector', () => {
    for (const key of MESSAGE_KEYS) {
      for (const lang of LANGS) {
        const text = fixedMessage(key, lang, { humanName: 'Dana' });
        expect(text, `${key}/${lang}`).not.toBe('');
        expect(detectOutbound(text, { humanName: 'Dana' }), `${key}/${lang}`).toEqual([]);
      }
    }
  });
});

describe('fixedMessage on a call (F2)', () => {
  it('speaks every fixed message in voice wording on a call, and the 911 unchanged', () => {
    // The plan's FD-64 wording, with {humanName} filled as Dana: "call you back" where a text says "reply" or "by text".
    const expected: Record<MessageKey, Record<Lang, string>> = {
      emergency_911: { en: fixedMessage('emergency_911', 'en', { humanName: 'Dana' }), es: fixedMessage('emergency_911', 'es', { humanName: 'Dana' }) },
      money_holding: {
        en: "I can't give prices or payment details on this call — Dana will call you back to go over them.",
        es: 'No puedo dar precios ni detalles de pago por teléfono — Dana le llamará para revisarlos con usted.',
      },
      person_handoff: { en: 'Of course — let me get Dana for you.', es: 'Claro — le comunico con Dana.' },
      prescription_handoff: {
        en: "I can't help with prescriptions or medication by phone. I've passed this to our clinical team, and they'll call you back.",
        es: 'No puedo ayudar con recetas ni medicamentos por teléfono. Pasé su consulta a nuestro equipo clínico y le llamarán.',
      },
      complaint_handoff: {
        en: "I'm sorry to hear that. I've passed this to Dana, who will call you back personally.",
        es: 'Lamento mucho oír eso. Pasé su mensaje a Dana, quien le llamará personalmente.',
      },
      clinical_handoff: {
        en: "That's a question for our clinical team — I've passed it to them, and they'll call you back.",
        es: 'Esa es una pregunta para nuestro equipo clínico — ya se la pasé y le llamarán.',
      },
      blocked_reply: {
        en: 'Let me get a team member to help with that — someone will call you back shortly.',
        es: 'Voy a pedirle a un miembro del equipo que le ayude — le llamarán en breve.',
      },
    };
    for (const key of MESSAGE_KEYS) {
      for (const lang of ['en', 'es'] as const) {
        const spoken = fixedMessage(key, lang, { humanName: 'Dana' }, { voice: true });
        expect(spoken, `${key}/${lang}`).toBe(expected[key][lang]);
        // Nothing about texting on a call, and nothing the outbound check would hold back.
        if (key !== 'emergency_911') expect(spoken, `${key}/${lang}`).not.toMatch(/\b(text|reply here|por mensaje|aquí)\b/i);
        expect(detectOutbound(spoken, { humanName: 'Dana' }), `${key}/${lang}`).toEqual([]);
      }
    }
    // Off a call nothing changes.
    expect(fixedMessage('money_holding', 'en', { humanName: 'Dana' }, { voice: false })).toBe(fixedMessage('money_holding', 'en', { humanName: 'Dana' }));
  });
});
