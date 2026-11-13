import { fillTemplate } from '../../lib/template.js';
import type { Lang } from './detect.js';

export type MessageKey =
  | 'emergency_911'
  | 'money_holding'
  | 'person_handoff'
  | 'prescription_handoff'
  | 'complaint_handoff'
  | 'clinical_handoff'
  | 'blocked_reply';

// Fixed copy (plan FD-27), sent as written. {human_name} is the practice's human contact; the
// copy never uses a pronoun for that person.
const MESSAGES: Record<MessageKey, Record<Lang, string>> = {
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
    en: "I can't give prices or payment details by text — {human_name} will call you shortly to go over them.",
    es: 'No puedo dar precios ni detalles de pago por mensaje — {human_name} le llamará pronto para revisarlos con usted.',
  },
  person_handoff: {
    en: "Of course — I'm getting {human_name} for you now. You'll hear back here shortly.",
    es: 'Claro — ahora mismo le comunico con {human_name}. Recibirá respuesta aquí en breve.',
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
    en: "I'm sorry to hear that. I've passed this to {human_name}, who will reach out to you personally.",
    es: 'Lamento mucho oír eso. Pasé su mensaje a {human_name}, quien se comunicará con usted personalmente.',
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

// The same messages spoken into a call (FD-64, F2): nobody replies to a call, so they say "call you back" where the
// text says "reply" or "by text". The 911 is the same on a call.
const VOICE_MESSAGES: Record<Exclude<MessageKey, 'emergency_911'>, Record<Lang, string>> = {
  money_holding: {
    en: "I can't give prices or payment details on this call — {human_name} will call you back to go over them.",
    es: 'No puedo dar precios ni detalles de pago por teléfono — {human_name} le llamará para revisarlos con usted.',
  },
  person_handoff: {
    en: 'Of course — let me get {human_name} for you.',
    es: 'Claro — le comunico con {human_name}.',
  },
  prescription_handoff: {
    en: "I can't help with prescriptions or medication by phone. I've passed this to our clinical team, and they'll call you back.",
    es: 'No puedo ayudar con recetas ni medicamentos por teléfono. Pasé su consulta a nuestro equipo clínico y le llamarán.',
  },
  complaint_handoff: {
    en: "I'm sorry to hear that. I've passed this to {human_name}, who will call you back personally.",
    es: 'Lamento mucho oír eso. Pasé su mensaje a {human_name}, quien le llamará personalmente.',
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

// Used only when no human contact is set yet, so the patient never reads "— will call you".
const NO_NAME: Record<Lang, string> = { en: 'our team', es: 'nuestro equipo' };

/** `voice`: the call's wording (FD-64). */
export function fixedMessage(key: MessageKey, lang: Lang, vars: { humanName: string }, o: { voice?: boolean } = {}): string {
  const name = vars.humanName.trim() || NO_NAME[lang];
  const text = o.voice === true && key !== 'emergency_911' ? VOICE_MESSAGES[key][lang] : MESSAGES[key][lang];
  return fillTemplate(text, { human_name: name });
}
