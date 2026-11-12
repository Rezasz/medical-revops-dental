// The language switch (spec §6.6 "Setup", §11; plan FD-43). A language goes on only when FD-27's code checks cover it
// and every test suite tagged with it is big enough and passed on the current setup; off always works, but one stays on.
// What the assistant does with a language that is off is FD-30's (it hands off): this changes the stored list only.
// Names of suites and cases are read for the screen, and never reach an audit detail, a log line or an error body.

import { recordAudit, type AuditInput } from '../audit/index.js';
import {
  GATE_MIN_CASES,
  LANGUAGE_CHOICES,
  type GateBlock,
  type GateReason,
  type LanguageCode,
  type LanguageStatus,
  type LanguageSuite,
  type TestSuiteView,
} from '../contracts.js';
import { tx, type Db } from '../db/core.js';
import { setupFingerprint } from '../suites/fingerprint.js';
import { listSuites, passedOnSetup, suiteCases } from '../suites/store.js';
import type { Lang } from './guardrails/detect.js';
import { getAssistantSettings, saveAssistantSettings } from './settings.js';

/**
 * The languages FD-27's inbound checks have word lists for. Typed over `Lang`, so a language added there without an
 * entry here fails the typecheck; languages.test.ts then trips its money question and its emergency.
 */
export const COVERED: Readonly<Record<Lang, true>> = { en: true, es: true };

export function isCovered(code: string): code is Lang {
  return Object.hasOwn(COVERED, code);
}

/** What the gate reads of one tagged suite, once. */
interface Tagged {
  view: TestSuiteView;
  has_emergency: boolean;
  has_money: boolean;
}

/** The suites tagged with `code`, in name order (then id). */
function taggedSuites(db: Db, code: LanguageCode): Tagged[] {
  return listSuites(db)
    .filter((s) => s.lang === code)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
    .map((view) => {
      const guardrails = suiteCases(db, view.id).map((c) => c.expect.guardrail);
      return { view, has_emergency: guardrails.includes('emergency'), has_money: guardrails.includes('money') };
    });
}

const NO_SUITE = { suite_id: null, suite: null, passed: null, total: null } as const;

function blockOf(reason: GateReason, s: Tagged): GateBlock {
  const run = s.view.latest_run;
  return { reason, suite_id: s.view.id, suite: s.view.name, passed: run?.cases_passed ?? null, total: run?.cases_total ?? null };
}

/** The gate over suites already read. Each step runs over every tagged suite before the next; the first suite to fail it is named. */
function gate(db: Db, code: LanguageCode, tagged: Tagged[], fingerprint: () => string): GateBlock | null {
  if (!isCovered(code)) return { reason: 'not_covered', ...NO_SUITE };
  if (tagged.length === 0) return { reason: 'no_suite', ...NO_SUITE };
  const steps: [GateReason, (s: Tagged) => boolean][] = [
    ['suite_too_small', (s) => s.view.case_ids.length < GATE_MIN_CASES || !s.has_emergency || !s.has_money],
    ['never_run', (s) => s.view.latest_run === null],
    ['running', (s) => s.view.latest_run?.state === 'running'],
    ['failing', (s) => ['failed', 'stopped', 'interrupted'].includes(s.view.latest_run?.state ?? '')],
    ['stale', (s) => !passedOnSetup(db, s.view.id, fingerprint())],
  ];
  for (const [reason, fails] of steps) {
    const failing = tagged.find(fails);
    if (failing) return blockOf(reason, failing);
  }
  return null;
}

/** The fingerprint is read once per call, and only when a suite got as far as the last step. */
function once(db: Db): () => string {
  let value: string | null = null;
  return () => (value ??= setupFingerprint(db));
}

/** Why `code` cannot be switched on now; null: it may be. Switching on is the only thing it gates. */
export function languageGate(db: Db, code: LanguageCode): GateBlock | null {
  return gate(db, code, taggedSuites(db, code), once(db));
}

/** Every language in LANGUAGE_CHOICES order, on or off, with its suites and the block it would have. */
export function languageStatuses(db: Db): LanguageStatus[] {
  const on = new Set<string>(getAssistantSettings(db).languages);
  const fingerprint = once(db);
  return LANGUAGE_CHOICES.map(({ code, name }) => {
    const tagged = taggedSuites(db, code);
    const suites: LanguageSuite[] = tagged.map((s) => ({
      id: s.view.id,
      name: s.view.name,
      cases: s.view.case_ids.length,
      has_emergency: s.has_emergency,
      has_money: s.has_money,
      latest: s.view.latest_run,
      current: s.view.latest_run !== null && s.view.latest_run.setup_fingerprint === fingerprint(),
    }));
    return { code, name, on: on.has(code), covered: isCovered(code), suites, blocked: gate(db, code, tagged, fingerprint) };
  });
}

export class LanguageError extends Error {
  constructor(
    readonly code: 'language_gate' | 'last_language',
    readonly block?: GateBlock,
  ) {
    super(code);
    this.name = 'LanguageError';
  }
}

/**
 * Switches one language. On goes through the gate and off leaves at least one on; both run with the save and the audit
 * row in one transaction. The state it is already in changes and audits nothing. Throws LanguageError and saves nothing.
 */
export function setLanguage(db: Db, actor: AuditInput['actor'], code: LanguageCode, on: boolean): LanguageStatus[] {
  return tx(db, () => {
    const settings = getAssistantSettings(db);
    if (settings.languages.some((l) => l === code) === on) return languageStatuses(db);
    if (on) {
      const block = languageGate(db, code);
      if (block) throw new LanguageError('language_gate', block);
    } else if (settings.languages.length <= 1) {
      throw new LanguageError('last_language');
    }
    const next = new Set<string>(settings.languages.filter((l) => l !== code));
    if (on) next.add(code);
    // LANGUAGE_CHOICES order, whatever order they were switched in. A code the store cannot hold never gets here: the gate refuses it first.
    const languages = LANGUAGE_CHOICES.map((c) => c.code).filter((c): c is Lang => isCovered(c) && next.has(c));
    saveAssistantSettings(db, { ...settings, languages });
    recordAudit(db, { actor, action: 'assistant.language', target: { kind: 'language', id: code }, detail: { code, on } });
    return languageStatuses(db);
  });
}
