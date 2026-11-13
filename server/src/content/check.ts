// The content check (FD-75, spec §6.9): pure, reading only its text and the names it is handed. Content is general
// education that never answers one person, so FD-70's public rules (treatment, "your visit", …) do not apply to it; what
// does is FD-27's outbound check (a price, a diagnosis, "you need", a coverage or result promise, a claim to be a person), and the
// featured patient's name: a post shows the smile, never the name. Submit and approve refuse any hit; nothing overrides.
//
// The 5★ quote is the other half: FD-70's public check drops every sentence that touches treatment, billing, a staff
// member, the visit or the patient relationship, and the code, never the model, writes the quote and its attribution.

import { detectOutbound } from '../assistant/guardrails/detect.js';
import { foldText } from '../assistant/guardrails/fold.js';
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
 * First-person relationship phrases that FD-70's second-person lists ("our patient", "your visit") cannot see: a reviewer
 * saying they are a patient confirms who they are, in public. Folded spellings, whole words, one phrase a line.
 */
const FIRST_PERSON_RELATIONSHIP: readonly string[] = [
  'been a patient',
  'been patients',
  'been coming here',
  'a patient here',
  'patients here',
];
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RELATIONSHIP_PATTERNS: readonly RegExp[] = FIRST_PERSON_RELATIONSHIP.map(
  (phrase) => new RegExp(`(?<![\\p{L}\\p{N}])${phrase.split(' ').map(escapeRe).join('\\s+')}(?![\\p{L}\\p{N}])`, 'u'),
);

const WORD_START = '(?<![\\p{L}\\p{N}])';
const WORD_END = '(?![\\p{L}\\p{N}])';
const word = (w: string): RegExp => new RegExp(`${WORD_START}(?:${w})${WORD_END}`, 'giu');
// "I was billed" reads "you were billed": the verb agrees, so FD-70's "you were billed" matches. Then the pronouns.
const SHIFTS: readonly (readonly [RegExp, string])[] = [
  [new RegExp(`${WORD_START}(?:i was|we were)\\s+(?=billed|charged)`, 'giu'), 'you were '],
  [word('mine'), 'yours'],
  [word('my|our'), 'your'],
  [word('me|us'), 'you'],
  [word('i|we'), 'you'],
  [word('mis?'), 'su'],
];

/**
 * A reviewer's sentence in the second person, for the check only. FD-70's public lists were written for a reply to a
 * patient ("your bill", "your insurance", "you were billed"), so a reviewer's own "my bill" or "I was billed" would pass
 * them. The sentence that is kept stays as written.
 */
function inSecondPerson(sentence: string): string {
  return SHIFTS.reduce((text, [pattern, to]) => text.replace(pattern, to), sentence);
}

/** The name's parts of 3 or more letters, split on spaces, hyphens, apostrophes and dots ("Mary-Ann O'Neil Jr." gives Mary, Ann, Neil). */
function nameParts(name: string): string[] {
  return name.split(/[\s\-'’.]+/u).filter((part) => [...part].filter((c) => /\p{L}/u.test(c)).length >= 3);
}

/** True when the sentence is a reviewer's own billing or patient-relationship words (see inSecondPerson). */
function firstPersonHit(sentence: string): boolean {
  if (checkPublicText(inSecondPerson(sentence), { staffNames: [], greetName: null }).some((h) => h.key === 'billing' || h.key === 'patient_relationship')) return true;
  const folded = foldText(sentence);
  return RELATIONSHIP_PATTERNS.some((pattern) => pattern.test(folded));
}

/**
 * The words of a 5★ review that may be quoted in public, verbatim: every sentence with an FD-70 public-check hit
 * (treatment, billing, the patient relationship, a staff name, the visit's time) is dropped, and so is one that FD-70
 * reads as billing or relationship once it is shifted to the second person ("My bill was lower than expected."), one with
 * a FD-27 outbound hit (a price, a diagnosis, a promise), one with a first-person relationship phrase ("I have been a
 * patient here"), and one holding the author's own name. The rest is kept in order, joined by a space or, across a
 * dropped run, by " … ", and cut at a sentence end at 280 characters or less. Null when fewer than 40 characters remain.
 */
export function quotableExcerpt(reviewBody: string, staffNames: readonly string[], authorName: string): string | null {
  const names = [...staffNames, ...nameParts(authorName)];
  let out = '';
  let gap = false;
  for (const raw of reviewBody.match(SENTENCE) ?? []) {
    const sentence = raw.trim();
    if (sentence === '') continue;
    if (
      checkPublicText(sentence, { staffNames: names, greetName: null }).length > 0 ||
      firstPersonHit(sentence) ||
      detectOutbound(sentence, { humanName: '' }).length > 0
    ) {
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
