// The language switch (spec §6.6 "Setup", §11; plan FD-43). Any signed-in user reads the languages and why one cannot be
// switched on; admins switch. A language goes on only when FD-27's code checks cover it and every test suite tagged with
// it is big enough and passed on the current setup. Ids, codes and reasons only on the wire for a refusal.

import type { LanguageCode, TestRunView } from './suites.js';

export type GateReason = 'not_covered' | 'no_suite' | 'suite_too_small' | 'never_run' | 'running' | 'failing' | 'stale';

/** The suite and run the reason is about; the suite and counts are null when the reason is not about one. */
export interface GateBlock {
  reason: GateReason;
  suite_id: number | null;
  suite: string | null;
  passed: number | null;
  total: number | null;
}

export interface LanguageSuite {
  id: number;
  name: string;
  cases: number;
  has_emergency: boolean;
  has_money: boolean;
  latest: TestRunView | null;
  /** the latest run's setup fingerprint is today's */
  current: boolean;
}

export interface LanguageStatus {
  code: LanguageCode;
  name: string;
  on: boolean;
  /** FD-27's code checks have word lists for it */
  covered: boolean;
  /** in name order */
  suites: LanguageSuite[];
  /** why it cannot be switched on now; computed for every language, on or off */
  blocked: GateBlock | null;
}

export interface LanguagesApi {
  'GET /api/assistant/languages': { res: { languages: LanguageStatus[] } };
  /** 409 `language_gate` (with `reason` and `suite_id`) or `last_language` */
  'PUT /api/assistant/languages': { body: { code: LanguageCode; on: boolean }; res: { languages: LanguageStatus[] } };
}

export const LANGUAGES_ROUTES = [
  'GET /api/assistant/languages',
  'PUT /api/assistant/languages',
] as const satisfies readonly (keyof LanguagesApi)[];

/** A suite tagged with a language needs at least this many cases to switch it on. */
export const GATE_MIN_CASES = 5;
