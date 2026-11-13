// Paid ads' fixed words (FD-73): the speed-to-lead text, its email subject, the platforms' labels and the lead's private
// note. The text is fixed and passes detectOutbound (texts.test.ts); only a first name and the practice's name go in.

import type { AdLocale, AdPlatform } from '../integrations/contracts/ads.js';
import { fillTemplate } from '../lib/template.js';

/** The assistant's first text to an ad lead (D13), in the lead's language. */
export const SPEED_TO_LEAD: Record<AdLocale, string> = {
  en: "Hi {first_name}, this is {practice}'s virtual assistant — thanks for reaching out! Would you like to book a visit? Reply with a day that suits you. Reply STOP to opt out.",
  es: 'Hola {first_name}, le escribe el asistente virtual de {practice} — ¡gracias por contactarnos! ¿Le gustaría agendar una visita? Responda con el día que le convenga. Responda STOP para no recibir más mensajes.',
};

/** The subject when the lead left only an email. */
export const SPEED_TO_LEAD_SUBJECT: Record<AdLocale, string> = {
  en: 'Your visit at {practice}',
  es: 'Su visita en {practice}',
};

export const AD_PLATFORM_LABELS: Record<AdPlatform, string> = {
  google: 'Google Ads',
  meta: 'Meta',
  tiktok: 'TikTok',
  youtube: 'YouTube',
};

/** One name: letters, with an apostrophe or a hyphen between them. No dot, so a web address never reads as one. */
const ONE_NAME = /^\p{L}[\p{L}\p{M}'’-]{0,39}$/u;

/**
 * The first word of what a platform sent as the first name, when it reads as a name; otherwise none. A platform's
 * field is someone else's input: a link or a phrase there never reaches the person in the assistant's words.
 */
export function greetingName(raw: string): string {
  const first = raw.trim().split(/\s+/)[0] ?? '';
  return ONE_NAME.test(first) && /\p{L}$/u.test(first) ? first : '';
}

export function speedToLeadText(locale: AdLocale, firstName: string, practice: string): string {
  return fillTemplate(SPEED_TO_LEAD[locale], { first_name: firstName, practice });
}

export function speedToLeadSubject(locale: AdLocale, practice: string): string {
  return fillTemplate(SPEED_TO_LEAD_SUBJECT[locale], { practice });
}

/** The conversation's private note: the platform, the name and the message, inside the app only. */
export function adLeadNote(platform: AdPlatform, lead: { first_name: string; last_name?: string; message?: string }): string {
  return [
    `Ad lead · ${AD_PLATFORM_LABELS[platform]}`,
    `First name: ${lead.first_name}`,
    ...(lead.last_name !== undefined ? [`Last name: ${lead.last_name}`] : []),
    ...(lead.message !== undefined ? [`Message: ${lead.message}`] : []),
  ].join('\n');
}
