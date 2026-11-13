// What patients mention (FD-70, spec §6.9): each review's topics, found from fixed English and Spanish phrases on FD-27's
// `foldText`, and the summary's top six by share of the last 30 days' reviews, each with its change against the 30
// days before. Pure.

import { foldText } from '../assistant/guardrails/fold.js';

export interface ReviewTopic {
  key: string;
  label: string;
  /** folded phrases, matched as whole words */
  phrases: readonly string[];
}

// One topic per line.
export const REVIEW_TOPICS: readonly ReviewTopic[] = [
  { key: 'friendly_team', label: 'Friendly team', phrases: ['friendly', 'kind staff', 'nice staff', 'welcoming', 'front desk', 'so nice', 'amables', 'amable', 'muy atentos'] },
  { key: 'gentle_care', label: 'Gentle care', phrases: ['gentle', 'painless', 'no pain', "didn't hurt", 'did not hurt', 'made me comfortable', 'nervous', 'anxious', 'sin dolor', 'cuidadosos'] },
  { key: 'wait_time', label: 'Wait time', phrases: ['wait', 'waited', 'waiting', 'on time', 'right on time', 'no wait', 'running late', 'espera', 'esperar', 'puntuales'] },
  { key: 'cleanliness', label: 'Cleanliness', phrases: ['clean', 'spotless', 'tidy', 'sanitary', 'limpio', 'limpia'] },
  { key: 'explains_clearly', label: 'Explains clearly', phrases: ['explained', 'explains', 'explaining', 'answered all my questions', 'took the time', 'clear explanation', 'me explicaron', 'explican'] },
  { key: 'easy_scheduling', label: 'Easy scheduling', phrases: ['easy to schedule', 'easy scheduling', 'scheduling was easy', 'booked online', 'easy to book', 'reminder texts', 'texted me', 'facil hacer cita', 'facil de agendar'] },
  { key: 'billing_insurance', label: 'Billing and insurance', phrases: ['billing', 'insurance', 'bill', 'charged', 'surprise charge', 'seguro', 'factura', 'cobro'] },
  { key: 'kids_family', label: 'Kids and family', phrases: ['kids', 'my son', 'my daughter', 'children', 'family', 'whole family', 'mis hijos', 'familia', 'ninos'] },
  { key: 'modern_office', label: 'Modern office', phrases: ['modern', 'state of the art', 'new equipment', 'technology', 'moderno', 'moderna'] },
  { key: 'emergency_help', label: 'Emergency help', phrases: ['emergency', 'same day', 'same-day', 'squeezed me in', 'fit me in', 'urgencia', 'emergencia'] },
];

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATTERNS = REVIEW_TOPICS.map((t) => ({
  key: t.key,
  pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${t.phrases.map((p) => p.split(' ').map(escape).join('\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'u'),
}));

/** The topics a review's text mentions, in REVIEW_TOPICS' order. */
export function topicsOf(text: string): string[] {
  const folded = foldText(text);
  return PATTERNS.filter((t) => t.pattern.test(folded)).map((t) => t.key);
}

const DAY_MS = 86_400_000;
const WINDOW_MS = 30 * DAY_MS;
const TOP = 6;

/**
 * The top topics by share of the last 30 days' reviews (0–1, to three places), each with its change in whole
 * percentage points against the 30 days before. Topics no recent review mentions are left out; ties keep the list's order.
 */
export function topicSummary(rows: readonly { posted_at: string; topics: readonly string[] }[], now: Date): { key: string; label: string; share: number; delta: number }[] {
  const t = now.getTime();
  const recent = rows.filter((r) => Date.parse(r.posted_at) > t - WINDOW_MS && Date.parse(r.posted_at) <= t);
  const before = rows.filter((r) => Date.parse(r.posted_at) > t - 2 * WINDOW_MS && Date.parse(r.posted_at) <= t - WINDOW_MS);
  if (recent.length === 0) return [];
  const shareIn = (set: readonly { topics: readonly string[] }[], key: string): number => (set.length === 0 ? 0 : set.filter((r) => r.topics.includes(key)).length / set.length);
  return REVIEW_TOPICS.map((topic) => {
    const share = shareIn(recent, topic.key);
    return { key: topic.key, label: topic.label, share: Math.round(share * 1000) / 1000, delta: Math.round((share - shareIn(before, topic.key)) * 100) };
  })
    .filter((x) => x.share > 0)
    .sort((a, b) => b.share - a.share)
    .slice(0, TOP);
}
