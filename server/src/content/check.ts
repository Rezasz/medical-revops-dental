// The content check (FD-75, spec §6.9): pure, reading only its text and the names it is handed. Content is general
// education that never answers one person, so FD-70's public rules (treatment, "your visit", …) do not apply to it; what
// does is FD-27's outbound check (a price, a diagnosis, "you need", a coverage promise, a claim to be a person), and the
// featured patient's name: a post shows the smile, never the name. Submit and approve refuse any hit; nothing overrides.
//
// The 5★ quote is the other half: FD-70's public check drops every sentence that touches treatment, billing, a staff
// member, the visit or the patient relationship, and the code, never the model, writes the quote and its attribution.

import { detectOutbound } from '../assistant/guardrails/detect.js';
import { checkPublicText, PUBLIC_CHECK_LABELS } from '../assistant/guardrails/public.js';
import type { ContentHitView } from '../contracts.js';

const PATIENT_NAME_LABEL = 'Names the featured patient';
const MAX_EXCERPT = 280;
const MIN_EXCERPT = 40;
const GAP = ' … ';

/**
 * FD-27's outbound hits with FD-70's labels ("Mentions a price"), then one `patient_name` hit when the text holds the
 * featured patient's first or last name as a whole word (FD-70's name matcher: case and accents folded, names under 3
 * letters not looked for). A `patient_name` hit never carries the name.
 */
export function contentHits(text: string, ctx: { humanName: string; patientNames: readonly string[] }): ContentHitView[] {
  const hits: ContentHitView[] = detectOutbound(text, { humanName: ctx.humanName }).map((h) => ({ key: h.key, label: PUBLIC_CHECK_LABELS[h.key], match: h.match }));
  if (ctx.patientNames.length > 0) {
    // The public check's staff-name matcher is a whole-word name matcher: its other rules are not content's.
    const named = checkPublicText(text, { staffNames: ctx.patientNames, greetName: null }).some((h) => h.key === 'staff_name');
    if (named) hits.push({ key: 'patient_name', label: PATIENT_NAME_LABEL, match: '' });
  }
  return hits;
}

/** Sentences as written: each runs to its closing . ! ? or … (with any closing quote or bracket), or to the end. */
const SENTENCE = /[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/gu;

/**
 * The words of a 5★ review that may be quoted in public, verbatim: every sentence with an FD-70 public-check hit
 * (treatment, billing, the patient relationship, a staff name, the visit's time) is dropped, the rest kept in order,
 * joined by a space or, across a dropped run, by " … ", and cut at a sentence end at 280 characters or less. Null when
 * fewer than 40 characters remain.
 */
export function quotableExcerpt(reviewBody: string, staffNames: readonly string[]): string | null {
  let out = '';
  let gap = false;
  for (const raw of reviewBody.match(SENTENCE) ?? []) {
    const sentence = raw.trim();
    if (sentence === '') continue;
    if (checkPublicText(sentence, { staffNames, greetName: null }).length > 0) {
      gap = true;
      continue;
    }
    const next = out === '' ? sentence : `${out}${gap ? GAP : ' '}${sentence}`;
    if (next.length > MAX_EXCERPT) break;
    out = next;
    gap = false;
  }
  return out.length >= MIN_EXCERPT ? out : null;
}

/** The quote as the code appends it: the excerpt in quotes, then the platform and five stars. Never a name, photo or link. */
export function quoteBlock(excerpt: string, platformName: string): string {
  return `“${excerpt}”\n— A ${platformName} review ★★★★★`;
}
