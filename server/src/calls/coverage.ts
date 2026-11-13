// Who answers a call (FD-64, spec §6.10 and §11): the voice agent's coverage and greeting, the pure coverage rule, and
// whether the agent can answer at all (a voice channel and an LLM). The greeting is checked like any outbound text.

import { z } from 'zod';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { foldText } from '../assistant/guardrails/fold.js';
import { VOICE_COVERAGES, type VoiceAgentSettings, type VoiceCoverage, type VoiceReadiness } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { llmKeySet } from '../today/engines.js';

export const VOICE_SETTINGS_KEY = 'voice_agent';

/** After hours plus overflow (§11); the greeting names no practice and no person, so it fits any install. */
export const DEFAULT_VOICE_SETTINGS: VoiceAgentSettings = {
  coverage: 'after_hours_overflow',
  greeting: "Hi, you've reached the practice's virtual assistant. I can help you schedule, reschedule or answer common questions, or connect you with the team.",
};

export const voiceSettingsSchema: z.ZodType<VoiceAgentSettings> = z.strictObject({
  coverage: z.enum(VOICE_COVERAGES),
  greeting: z.string().trim().min(1).max(400),
});

/** The greeting's two rules beyond its shape: it says it is a virtual assistant, and it trips no outbound check. */
export function greetingProblem(greeting: string, humanName: string): 'greeting_disclosure' | 'greeting_unsafe' | null {
  if (!foldText(greeting).includes('virtual assistant')) return 'greeting_disclosure';
  if (detectOutbound(greeting, { humanName }).length > 0) return 'greeting_unsafe';
  return null;
}

/** The saved settings, or the default when the key is unset or no longer valid. */
export function getVoiceSettings(db: Db): VoiceAgentSettings {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(VOICE_SETTINGS_KEY) as string | undefined;
  let parsed: unknown;
  try {
    parsed = value === undefined ? undefined : (JSON.parse(value) as unknown);
  } catch {
    parsed = undefined;
  }
  const r = voiceSettingsSchema.safeParse(parsed);
  return r.success ? r.data : structuredClone(DEFAULT_VOICE_SETTINGS);
}

/** Checks the shape, then saves. The route checks the greeting's rules (greetingProblem) and audits. */
export function saveVoiceSettings(db: Db, s: VoiceAgentSettings): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(
    VOICE_SETTINGS_KEY,
    JSON.stringify(voiceSettingsSchema.parse(s)),
  );
}

/** Pure. Overflow is the desk's state on the incoming event: the provider says whether the front desk is busy. */
export function agentAnswers(coverage: VoiceCoverage, f: { open: boolean; desk: 'free' | 'busy' }): boolean {
  const overflow = f.open && f.desk === 'busy';
  switch (coverage) {
    case 'off':
      return false;
    case 'after_hours':
      return !f.open;
    case 'overflow':
      return overflow;
    case 'after_hours_overflow':
      return !f.open || overflow;
    case 'always':
      return true;
  }
}

/** An enabled voice channel (its call control), and an LLM for FD-30's turn. It asks the registry for no provider. */
export function voiceReadiness(deps: AppDeps): VoiceReadiness {
  return { channel: (deps.channels.voiceControl?.() ?? null) !== null, llm: llmKeySet(deps) };
}
