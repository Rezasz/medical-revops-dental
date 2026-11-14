// Who is asked (FD-84, spec §6.11): pure. The job gathers the facts of one resolution and asks here, so each rule is
// one line to read. The reasons are in the order the rules are checked; the first that holds is the answer.

import type { Channel, IsoTime } from '../contracts.js';

/** One survey per address in this many days. */
const RECENT_MS = 30 * 24 * 60 * 60 * 1000;
const CHANNELS: readonly string[] = ['sms', 'email', 'whatsapp'];
/**
 * A hand-off after which a survey would be unkind: the patient was in distress or upset. Its `via` names an emergency or
 * a complaint as a word of its own: the guardrail cards (`card:emergency`, `card:complaint`), and a scenario the engine
 * placed the turn on (`emergency_broken_tooth`, `complaint`). The live job and the demo history both ask here.
 */
const NEVER_AFTER = /(?:^|[:_])(?:emergency|complaint)(?:$|[:_])/;

export const neverSurveyAfter = (via: string): boolean => NEVER_AFTER.test(via);

export type SurveySkip = 'channel' | 'demo' | 'emergency_or_complaint' | 'recent' | 'opted_out';

export function surveySkip(
  e: { channel: Channel | null; demo: boolean; vias: readonly string[]; lastSurveyAt: IsoTime | null; optedOut: boolean },
  now: Date,
): SurveySkip | null {
  if (e.channel === null || !CHANNELS.includes(e.channel)) return 'channel';
  if (e.demo) return 'demo';
  if (e.vias.some(neverSurveyAfter)) return 'emergency_or_complaint';
  if (e.lastSurveyAt !== null && now.getTime() - Date.parse(e.lastSurveyAt) < RECENT_MS) return 'recent';
  if (e.optedOut) return 'opted_out';
  return null;
}
