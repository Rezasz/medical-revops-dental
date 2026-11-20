// The turn's decisions that need no store (FD-30 rules 2–3 and 8, with E1's order): which card acts on the inbound
// hits and the classifier's flags, in which language its fixed message goes out, which scenario a turn runs, and the
// greeting the first assistant message carries. The engine does what these say.

import { CATCH_ALL_SCENARIO, type AssistantSettings, type Channel, type Scenario } from '../contracts.js';
import type { Classification } from './classify.js';
import type { GuardrailCard, GuardrailId } from './guardrails/cards.js';
import type { Hit, InboundKey, Lang } from './guardrails/detect.js';
import { humanFirstName } from './settings.js';
import { fixedText } from './texts.js';

/** One reason to act: a code hit or a classifier flag, already mapped to its card. */
export interface Signal {
  card: GuardrailId;
  lang: Lang | 'any';
  source: 'code' | 'flag';
  /** a code hit's matched words: trace only */
  match?: string;
}

const HIT_CARD: Record<InboundKey, GuardrailId> = {
  emergency: 'emergency',
  person_request: 'person_request',
  complaint: 'complaint',
  prescription: 'prescription',
  money: 'money',
};

type CardFlag = Exclude<keyof Classification['flags'], 'opt_out'>;
/** The flags' order: emergency first (E1 puts the opt-out right after it), as the code hits are ordered. */
export const FLAG_ORDER: readonly CardFlag[] = ['emergency', 'person', 'complaint', 'prescription', 'clinical', 'money'];
const FLAG_CARD: Record<CardFlag, GuardrailId> = {
  emergency: 'emergency',
  person: 'person_request',
  complaint: 'complaint',
  prescription: 'prescription',
  clinical: 'clinical',
  money: 'money',
};

/** The code hits as signals, in the detector's order, keeping only cards that are switched on. */
export function hitSignals(hits: readonly Hit<InboundKey>[], cards: readonly GuardrailCard[]): Signal[] {
  const on = new Set(cards.map((c) => c.id));
  return hits.map((h): Signal => ({ card: HIT_CARD[h.key], lang: h.lang, source: 'code', match: h.match })).filter((s) => on.has(s.card));
}

/** The classifier's flags as signals, in FLAG_ORDER, in the classification's language. */
export function flagSignals(c: Classification, cards: readonly GuardrailCard[]): Signal[] {
  const on = new Set(cards.map((x) => x.id));
  const lang: Lang | 'any' = c.language === 'other' ? 'any' : c.language;
  return FLAG_ORDER.filter((f) => c.flags[f])
    .map((f): Signal => ({ card: FLAG_CARD[f], lang, source: 'flag' }))
    .filter((s) => on.has(s.card));
}

export type InboundPlan =
  /** the card acts; then the opt-out is recorded when one was asked for */
  | { kind: 'card'; signal: Signal; thenOptOut: boolean }
  /** the opt-out is recorded; the first other signal, if any, hands off without a message */
  | { kind: 'opt_out'; silent: Signal | null }
  | { kind: 'none' };

/**
 * E1's order over the signals so far: an emergency acts first (then the opt-out); an opt-out with no emergency stops
 * every other card, which only routes; otherwise the first signal's card acts.
 */
export function planFor(signals: readonly Signal[], optOut: boolean): InboundPlan {
  const emergency = signals.find((s) => s.card === 'emergency');
  if (emergency) return { kind: 'card', signal: emergency, thenOptOut: optOut };
  if (optOut) return { kind: 'opt_out', silent: signals[0] ?? null };
  const first = signals[0];
  return first ? { kind: 'card', signal: first, thenOptOut: false } : { kind: 'none' };
}

/** A fixed message's language: the hit's, or for `any` the linked patient's when Spanish, else English. */
export function messageLang(lang: Lang | 'any', patientLang: string | null): Lang {
  if (lang !== 'any') return lang;
  return patientLang === 'es' ? 'es' : 'en';
}

/** Whether the classified language is one the assistant answers in. */
export function answersIn(language: Classification['language'], settings: Pick<AssistantSettings, 'languages'>): language is Lang {
  return language !== 'other' && settings.languages.includes(language);
}

export interface HintResult {
  key: string;
  scenario_key: string;
  via: string;
}

export interface Placement {
  /** null: the front office draft */
  scenario: Scenario | null;
  /** the turn hint that chose the scenario, when it was a hint */
  hint: string | null;
  /** the `via` every runAction of the turn passes */
  via: string;
}

/** The front office draft's via: no scenario was placed. */
export const NO_SCENARIO_VIA = 'no_scenario';

/**
 * Rule 3: the classifier's scenario when it is confident and the scenario is on; otherwise the first hint naming an
 * enabled scenario; otherwise the catch-all when it is on (FD-170) and the classifier either said, confidently, that no
 * scenario fits, or leaned towards an auto one; otherwise none. An unsure lean towards a scenario a person checks
 * (draft or human), or a classifier that failed (UNCLASSIFIED: unsure, nothing picked), stays the front office draft.
 * When a hint names the matched scenario, whoever chose it, its via is the turn's. Nothing picks the catch-all by name:
 * a hint naming it (the thread's active scenario) would shadow the workflows' hints after it.
 */
export function place(c: Classification, enabled: readonly Scenario[], hints: readonly HintResult[]): Placement {
  const byKey = (key: string | null): Scenario | null =>
    key === null || key === CATCH_ALL_SCENARIO ? null : (enabled.find((s) => s.key === key) ?? null);
  const usable = hints.filter((h) => byKey(h.scenario_key) !== null);
  const chosen = c.confidence === 'high' ? byKey(c.scenario_key) : null;
  if (chosen) {
    const naming = usable.find((h) => h.scenario_key === chosen.key);
    return { scenario: chosen, hint: null, via: naming ? naming.via : chosen.key };
  }
  const first = usable[0];
  if (first) return { scenario: byKey(first.scenario_key), hint: first.key, via: first.via };
  const rest = enabled.find((s) => s.key === CATCH_ALL_SCENARIO);
  const lean = byKey(c.scenario_key);
  const open = lean === null ? c.scenario_key === null && c.confidence === 'high' : lean.policy === 'auto';
  if (rest && open) return { scenario: rest, hint: null, via: rest.key };
  return { scenario: null, hint: null, via: NO_SCENARIO_VIA };
}

/**
 * The greeting the conversation's first assistant message starts with, or null on a channel that has none. Webchat has
 * none (FD-67, F1): the chat panel already shows the chat greeting and the after-hours line as page copy.
 *
 * A Spanish first message (FD-164), with Spanish switched on, reads the practice's Spanish greetings, else the code's
 * Spanish default; `lang` null (not classified yet) or English reads the practice's own greetings as before.
 */
export function greetingFor(
  channel: Channel | null,
  settings: Pick<AssistantSettings, 'greetings' | 'greetings_es' | 'languages' | 'human_name'>,
  closed: boolean,
  lang: Lang | null = null,
  practiceName = '',
): string | null {
  if (channel !== 'sms' && channel !== 'whatsapp') return null;
  const [text, afterHours] = lang === 'es' && settings.languages.includes('es') ? spanishGreetings(settings, practiceName) : [settings.greetings.text, settings.greetings.after_hours];
  return closed ? `${text}\n${afterHours}` : text;
}

function spanishGreetings(settings: Pick<AssistantSettings, 'greetings_es' | 'human_name'>, practiceName: string): [string, string] {
  if (settings.greetings_es) return [settings.greetings_es.text, settings.greetings_es.after_hours];
  const human = humanFirstName(settings);
  const vars = { practice_name: practiceName, human_name: human, human_word: human.toUpperCase() };
  const suffix = human === '' ? '_no_human' : '';
  return [fixedText(`greeting_text${suffix}`, 'es', vars), fixedText(`greeting_after_hours${suffix}`, 'es', vars)];
}

/** The reply with its greeting above it, when there is one. */
export function withGreeting(greeting: string | null, reply: string): string {
  return greeting === null ? reply : `${greeting}\n\n${reply}`;
}
