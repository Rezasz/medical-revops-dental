// Opt-out intent inside a sentence (FD-30 consultant E1): "please stop texting me", "take me off your list", "no me
// manden más mensajes". FD-16's keyword handler reads only a message that is the word itself; this reads the words a
// reasonable person reads as revoking consent, in English and Spanish always, whole words, after foldText. Other
// languages rely on the classifier's opt_out flag. Pure; the match goes to the trace only, never a log.

import { foldText } from './guardrails/fold.js';

const EN: readonly RegExp[] = [
  // stop texting me, quit messaging me, cease contacting me — not "don't stop sending me reminders"
  /(?<!\b(?:don'?t|do not|never|dont) )\b(?:stop|quit|cease)\s+(?:texting|messaging|emailing|contacting|sending me)\b/u,
  /\b(?:don'?t|do not|dont|never)\s+(?:text|message|email|contact)\s+me\b/u,
  /\b(?:take|remove)\s+(?:me|my (?:number|phone(?: number)?|email))\s+(?:off|from)\b/u,
  /\bunsubscribe me\b/u,
  /\bopt me out\b/u,
  /\bno more (?:texts|text messages|messages|emails)\b/u,
  /\blose my number\b/u,
];

const ES: readonly RegExp[] = [
  /\bno me (?:manden|envien|escriban)\s+(?:mas|mensajes|textos|correos)\b/u,
  /\bya no quiero (?:recibir )?mensajes\b/u,
  /\bdejen de (?:mandarme|escribirme)\b/u,
  /\bsaquenme de (?:la|su|esta) lista\b/u,
  /\bdenme de baja\b/u,
];

export function detectOptOutIntent(text: string): { lang: 'en' | 'es'; match: string } | null {
  const t = foldText(text);
  for (const re of EN) {
    const m = re.exec(t);
    if (m) return { lang: 'en', match: m[0] };
  }
  for (const re of ES) {
    const m = re.exec(t);
    if (m) return { lang: 'es', match: m[0] };
  }
  return null;
}
