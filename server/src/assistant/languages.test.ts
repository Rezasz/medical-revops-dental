import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, makeDeps, seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { GATE_MIN_CASES, LANGUAGE_CHOICES, type GateBlock, type GateReason, type LanguageCode } from '../contracts.js';
import type { Db } from '../db/core.js';
import { nowIso } from '../lib/clock.js';
import { ScenarioInput, upsertScenario } from './scenarios.js';
import { setupFingerprint } from '../suites/fingerprint.js';
import { passedOnSetup } from '../suites/store.js';
import { type Lang, detectInbound } from './guardrails/detect.js';
import { COVERED, isCovered, LanguageError, languageGate, languageStatuses, setLanguage } from './languages.js';
import { getAssistantSettings, saveAssistantSettings } from './settings.js';
import { setupScore } from './setupScore.js';

let tmp: TmpDb | null = null;
let restore: (() => void) | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
  restore?.();
  restore = null;
});

/** The practice clock frozen first: every row below is stamped from it. */
function setup(): Db {
  restore = freezeClock('2026-11-12T17:00:00.000Z');
  tmp = tmpDb();
  return tmp.db;
}

type Kind = 'plain' | 'emergency' | 'money';
/** n cases, with the first of each kind named in `kinds` and the rest plain. */
const cases = (n: number, kinds: Kind[] = ['emergency', 'money']): Kind[] => Array.from({ length: n }, (_, i) => kinds[i] ?? 'plain');

let seq = 0;
/** A suite tagged `lang`, its cases written with SQL in FD-42's schema: one case per entry. */
function suite(db: Db, name: string, lang: LanguageCode | null, kinds: Kind[]): number {
  const at = nowIso();
  const id = Number(db.prepare('INSERT INTO test_suites (name, lang, created_at, updated_at) VALUES (?, ?, ?, ?)').run(name, lang, at, at).lastInsertRowid);
  kinds.forEach((kind, i) => {
    seq += 1;
    const expect = kind === 'plain' ? {} : { guardrail: kind };
    const caseId = Number(
      db
        .prepare("INSERT INTO test_cases (title, channel, patient_id, inputs, expect, created_by, created_at, updated_at) VALUES (?, 'sms', NULL, ?, ?, NULL, ?, ?)")
        .run(`Case ${seq}`, JSON.stringify(['Hello']), JSON.stringify(expect), at, at).lastInsertRowid,
    );
    db.prepare('INSERT INTO test_suite_cases (suite_id, case_id, position) VALUES (?, ?, ?)').run(id, caseId, i + 1);
  });
  return id;
}

type State = 'running' | 'passed' | 'failed' | 'stopped' | 'interrupted';
const OLD = 'a'.repeat(64);
/** One run, newest last; `fingerprint` defaults to the setup as it is now. */
function run(db: Db, suiteId: number, state: State, o: { fingerprint?: string; passed?: number; total?: number } = {}): void {
  const total = o.total ?? 5;
  const passed = o.passed ?? (state === 'passed' ? total : 0);
  db.prepare(
    `INSERT INTO test_runs (suite_id, state, model, setup_fingerprint, cases_total, cases_passed, cases_failed, started_at, finished_at)
     VALUES (?, ?, 'openai:gpt-test', ?, ?, ?, ?, ?, ?)`,
  ).run(suiteId, state, o.fingerprint ?? setupFingerprint(db), total, passed, total - passed, nowIso(), state === 'running' ? null : nowIso());
}

/** A suite that clears every step for `lang`. */
function readySuite(db: Db, name: string, lang: LanguageCode): number {
  const id = suite(db, name, lang, cases(GATE_MIN_CASES));
  run(db, id, 'passed');
  return id;
}

const setLanguages = (db: Db, languages: Lang[]): void => saveAssistantSettings(db, { ...getAssistantSettings(db), languages });
const NONE = { suite_id: null, suite: null, passed: null, total: null };
const actor = (db: Db) => ({ kind: 'staff' as const, id: seedAgent(db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' }).id });
const audits = (db: Db) =>
  db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action = 'assistant.language' ORDER BY id").all() as {
    actor_kind: string;
    actor_id: number;
    action: string;
    target_kind: string;
    target_id: string;
    detail: string;
  }[];

function refusal(fn: () => unknown): LanguageError {
  try {
    fn();
  } catch (err) {
    if (err instanceof LanguageError) return err;
    throw err;
  }
  throw new Error('expected a LanguageError');
}

describe('the language switch', () => {
  it("every covered language's own money question and emergency trip the inbound checks", () => {
    // Keyed by Lang: a language added to FD-27 without a row here fails the typecheck, and COVERED without it, below.
    const ROWS: Record<Lang, { money: string; emergency: string }> = {
      en: { money: 'How much is a cleaning?', emergency: "My face is swollen and I can't swallow" },
      es: { money: '¿Cuánto cuesta una limpieza?', emergency: 'Tengo la cara hinchada y no puedo tragar' },
    };
    const covered = Object.keys(COVERED);
    expect(covered.length).toBeGreaterThan(0);
    for (const code of covered) {
      const row = (ROWS as Partial<Record<string, { money: string; emergency: string }>>)[code];
      expect(row, `COVERED has ${code} but this table has no row for it`).toBeDefined();
      const keys = (text: string) => detectInbound(text, { langs: [code as Lang], humanName: 'Dana' }).map((h) => h.key);
      expect(keys(row!.money), `${code} money`).toContain('money');
      expect(keys(row!.emergency), `${code} emergency`).toContain('emergency');
    }
    for (const code of Object.keys(ROWS)) expect(covered, `${code} has a row but is not covered`).toContain(code);
    expect([isCovered('en'), isCovered('es'), isCovered('fa'), isCovered('toString')]).toEqual([true, true, false, false]);
  });

  it('Farsi is refused as not covered whatever its suites', () => {
    const db = setup();
    readySuite(db, 'Farsi basics', 'fa');
    const before = getAssistantSettings(db);

    expect(languageGate(db, 'fa')).toEqual({ reason: 'not_covered', ...NONE });
    const err = refusal(() => setLanguage(db, actor(db), 'fa', true));
    expect([err.code, err.block]).toEqual(['language_gate', { reason: 'not_covered', ...NONE }]);
    expect(getAssistantSettings(db)).toEqual(before);
    expect(audits(db)).toEqual([]);

    const fa = languageStatuses(db).find((s) => s.code === 'fa')!;
    expect(fa).toMatchObject({ name: 'Farsi', on: false, covered: false, blocked: { reason: 'not_covered' } });
    // Its suite is still listed: the screen shows what exists.
    expect(fa.suites.map((s) => s.name)).toEqual(['Farsi basics']);
    // Switching it off is a state it is already in.
    expect(setLanguage(db, actor(db), 'fa', false).map((s) => s.code)).toEqual(['en', 'es', 'fa']);
  });

  it('each reason is reported in order', () => {
    const db = setup();
    const gate = () => languageGate(db, 'es');
    const block = (reason: GateReason, id: number, counts: { passed: number | null; total: number | null } = { passed: null, total: null }): GateBlock => ({
      reason,
      suite_id: id,
      suite: 'Spanish basics',
      ...counts,
    });

    expect(gate(), 'no suite tagged').toEqual({ reason: 'no_suite', ...NONE });
    // A suite tagged another language, or none, is not Spanish's.
    suite(db, 'English basics', 'en', cases(5));
    suite(db, 'Untagged', null, cases(5));
    expect(gate(), 'only other suites').toEqual({ reason: 'no_suite', ...NONE });

    const id = suite(db, 'Spanish basics', 'es', cases(4));
    expect(gate(), '4 cases').toEqual(block('suite_too_small', id));
    // A fifth case makes it big enough; it has an emergency and a money case.
    const add = (kind: Kind): void => {
      const caseId = Number(
        db
          .prepare("INSERT INTO test_cases (title, channel, patient_id, inputs, expect, created_by, created_at, updated_at) VALUES ('Another', 'sms', NULL, '[\"Hello\"]', ?, NULL, ?, ?)")
          .run(JSON.stringify(kind === 'plain' ? {} : { guardrail: kind }), nowIso(), nowIso()).lastInsertRowid,
      );
      const next = (db.prepare('SELECT max(position) FROM test_suite_cases WHERE suite_id = ?').pluck().get(id) as number) + 1;
      db.prepare('INSERT INTO test_suite_cases (suite_id, case_id, position) VALUES (?, ?, ?)').run(id, caseId, next);
    };
    add('plain');
    expect(gate(), '5 cases, emergency and money').toEqual(block('never_run', id));

    // The same size without a money case, and without an emergency case.
    const noMoney = suite(db, 'No money', 'es', cases(5, ['emergency']));
    expect(gate(), 'a second suite with no money').toEqual({ ...block('suite_too_small', noMoney), suite: 'No money' });
    db.prepare('DELETE FROM test_suites WHERE id = ?').run(noMoney);
    const noEmergency = suite(db, 'No emergency', 'es', cases(5, ['money']));
    expect(gate(), 'a second suite with no emergency').toEqual({ ...block('suite_too_small', noEmergency), suite: 'No emergency' });
    db.prepare('DELETE FROM test_suites WHERE id = ?').run(noEmergency);

    expect(gate(), 'never run').toEqual(block('never_run', id));
    run(db, id, 'running', { passed: 2 });
    expect(gate(), 'running').toEqual(block('running', id, { passed: 2, total: 5 }));
    run(db, id, 'failed', { passed: 4 });
    expect(gate(), 'failed').toEqual(block('failing', id, { passed: 4, total: 5 }));
    run(db, id, 'stopped', { passed: 1 });
    expect(gate(), 'stopped').toEqual(block('failing', id, { passed: 1, total: 5 }));
    run(db, id, 'interrupted', { passed: 3 });
    expect(gate(), 'interrupted').toEqual(block('failing', id, { passed: 3, total: 5 }));
    run(db, id, 'passed', { fingerprint: OLD });
    expect(gate(), 'passed on an older setup').toEqual(block('stale', id, { passed: 5, total: 5 }));
    run(db, id, 'passed');
    expect(gate(), 'passed on this setup').toBeNull();

    // Only the latest run counts: a failure after the pass blocks again.
    run(db, id, 'failed', { passed: 0 });
    expect(gate(), 'failed after a pass').toEqual(block('failing', id, { passed: 0, total: 5 }));
  });

  it('a suite needs 5 cases: 4 is too small and 5 is not', () => {
    const db = setup();
    const four = suite(db, 'Four', 'es', cases(4));
    run(db, four, 'passed', { total: 4 });
    expect(languageGate(db, 'es')).toMatchObject({ reason: 'suite_too_small', suite_id: four, passed: 4, total: 4 });
    db.prepare('DELETE FROM test_suites WHERE id = ?').run(four);
    readySuite(db, 'Five', 'es');
    expect(languageGate(db, 'es')).toBeNull();
  });

  it('every tagged suite must pass, not just one', () => {
    const db = setup();
    // "apple" sorts after "Banana" by code point and before it by name: the block names the first by name.
    const apple = readySuite(db, 'apple', 'es');
    const banana = suite(db, 'Banana', 'es', cases(5));
    expect(languageGate(db, 'es'), 'the second in name order was never run').toEqual({ reason: 'never_run', suite_id: banana, suite: 'Banana', passed: null, total: null });
    run(db, banana, 'failed', { passed: 3 });
    expect(languageGate(db, 'es'), 'the second failed').toMatchObject({ reason: 'failing', suite_id: banana, passed: 3, total: 5 });
    run(db, banana, 'passed');
    expect(languageGate(db, 'es'), 'both passed').toBeNull();
    run(db, apple, 'running', { passed: 1 });
    expect(languageGate(db, 'es'), 'the first is running now').toMatchObject({ reason: 'running', suite_id: apple });

    // A step runs over every suite before the next starts: a later suite's too-small beats an earlier one's never-run.
    db.prepare('DELETE FROM test_runs').run();
    const tiny = suite(db, 'Cherry', 'es', cases(2));
    expect(languageGate(db, 'es'), 'apple and Banana never ran, Cherry is too small').toMatchObject({ reason: 'suite_too_small', suite_id: tiny, suite: 'Cherry' });

    // The status lists every tagged suite in name order, with what the screen needs of each.
    const es = languageStatuses(db).find((s) => s.code === 'es')!;
    expect(es.suites.map((s) => [s.name, s.cases, s.has_emergency, s.has_money, s.latest, s.current])).toEqual([
      ['apple', 5, true, true, null, false],
      ['Banana', 5, true, true, null, false],
      ['Cherry', 2, true, true, null, false],
    ]);
  });

  it('changing a scenario after a pass makes it stale; switching a language does not', () => {
    const db = setup();
    const id = readySuite(db, 'Spanish basics', 'es');
    expect(languageGate(db, 'es')).toBeNull();

    setLanguage(db, actor(db), 'es', true);
    expect(getAssistantSettings(db).languages).toEqual(['en', 'es']);
    expect(passedOnSetup(db, id, setupFingerprint(db)), 'switching on').toBe(true);
    setLanguage(db, actor(db), 'es', false);
    expect(passedOnSetup(db, id, setupFingerprint(db)), 'switching off').toBe(true);
    expect(languageGate(db, 'es'), 'still clear after both').toBeNull();
    expect(languageStatuses(db).find((s) => s.code === 'es')!.suites[0]).toMatchObject({ id, current: true });

    upsertScenario(db, ScenarioInput.parse({ key: 'hours', title: 'Hours', when_applies: 'Asks when the practice is open.', steps: '1. Answer.', policy: 'auto', team_key: null }));
    expect(languageGate(db, 'es'), 'a scenario changed').toEqual({ reason: 'stale', suite_id: id, suite: 'Spanish basics', passed: 5, total: 5 });
    expect(languageStatuses(db).find((s) => s.code === 'es')!.suites[0]).toMatchObject({ id, current: false });
    expect(() => setLanguage(db, actor(db), 'es', true)).toThrow(LanguageError);
  });

  it('switching on is gated, and saved in LANGUAGE_CHOICES order with every other field as read', () => {
    const db = setup();
    setLanguages(db, ['es']);
    const before = getAssistantSettings(db);
    readySuite(db, 'English basics', 'en');

    // Spanish is on already with no suite at all, and English comes on after it: the order is the choices', not the clicks'.
    const statuses = setLanguage(db, actor(db), 'en', true);
    expect(getAssistantSettings(db)).toEqual({ ...before, languages: ['en', 'es'] });
    expect(statuses.map((s) => [s.code, s.on])).toEqual([['en', true], ['es', true], ['fa', false]]);
    expect(languageStatuses(db)).toEqual(statuses);
    expect(statuses.map((s) => s.code)).toEqual(LANGUAGE_CHOICES.map((c) => c.code));

    // A language already on is reported on with the block it would have: it stays on until someone switches it off.
    expect(statuses.find((s) => s.code === 'es')).toMatchObject({ on: true, covered: true, blocked: { reason: 'no_suite' } });
    expect(statuses.find((s) => s.code === 'en')).toMatchObject({ on: true, blocked: null });

    // Off and on again goes through the gate: Spanish has no suite.
    setLanguage(db, actor(db), 'es', false);
    const err = refusal(() => setLanguage(db, actor(db), 'es', true));
    expect([err.code, err.block]).toEqual(['language_gate', { reason: 'no_suite', ...NONE }]);
    expect(getAssistantSettings(db).languages).toEqual(['en']);
  });

  it('switching off works until one language is left', () => {
    const db = setup();
    setLanguages(db, ['en', 'es']);

    expect(setLanguage(db, actor(db), 'es', false).map((s) => [s.code, s.on])).toEqual([['en', true], ['es', false], ['fa', false]]);
    expect(getAssistantSettings(db).languages).toEqual(['en']);
    const last = refusal(() => setLanguage(db, actor(db), 'en', false));
    expect([last.code, last.block]).toEqual(['last_language', undefined]);
    expect(getAssistantSettings(db).languages).toEqual(['en']);

    // The one that stays on need not be English.
    setLanguages(db, ['es']);
    expect(refusal(() => setLanguage(db, actor(db), 'es', false)).code).toBe('last_language');
    setLanguages(db, ['en', 'es']);
    setLanguage(db, actor(db), 'en', false);
    expect(getAssistantSettings(db).languages).toEqual(['es']);
    // Off needs no suite and no gate, whatever state the suites are in.
    expect(audits(db).map((a) => a.detail)).toEqual([JSON.stringify({ code: 'es', on: false }), JSON.stringify({ code: 'en', on: false })]);
  });

  it('a switch is audited with code and on, once, and a no-op is not', () => {
    const db = setup();
    const who = actor(db);
    readySuite(db, 'Spanish basics', 'es');

    setLanguage(db, who, 'es', true);
    expect(audits(db)).toEqual([
      { actor_kind: 'staff', actor_id: who.id, action: 'assistant.language', target_kind: 'language', target_id: 'es', detail: JSON.stringify({ code: 'es', on: true }) },
    ]);

    // The state it is already in: statuses back, nothing written, nothing audited.
    const settingsRow = () => db.prepare("SELECT value FROM settings WHERE key = 'assistant'").pluck().get();
    const stored = settingsRow();
    expect(setLanguage(db, who, 'es', true).find((s) => s.code === 'es')!.on).toBe(true);
    expect(setLanguage(db, who, 'fa', false).find((s) => s.code === 'fa')!.on).toBe(false);
    expect(settingsRow()).toBe(stored);
    expect(audits(db)).toHaveLength(1);

    setLanguage(db, who, 'es', false);
    expect(audits(db).map((a) => a.detail)).toEqual([JSON.stringify({ code: 'es', on: true }), JSON.stringify({ code: 'es', on: false })]);
    expect(setLanguage(db, who, 'es', false)).toHaveLength(3);
    expect(audits(db)).toHaveLength(2);

    // A refusal audits nothing and saves nothing.
    refusal(() => setLanguage(db, who, 'en', false));
    run(db, 1, 'failed');
    refusal(() => setLanguage(db, who, 'es', true));
    expect(audits(db)).toHaveLength(2);
    expect(getAssistantSettings(db).languages).toEqual(['en']);
  });

  it("the setup score's proof check reads the same stored languages a switch writes", () => {
    const db = setup();
    setLanguages(db, ['en', 'es']);
    readySuite(db, 'English basics', 'en');
    const { deps } = makeDeps({}, tmp!);
    const prove = () => setupScore(deps).checks.find((c) => c.id === 'prove')!;

    // Spanish is on with no suite behind it: the score says so, from the stored list.
    expect(prove()).toMatchObject({ done: false, detail: 'Not yet proven: Spanish' });
    setLanguage(db, actor(db), 'es', false);
    expect(prove()).toMatchObject({ done: true, detail: 'English proven' });
  });

  it('the block names the first suite in name order, not the first created', () => {
    const db = setup();
    // Created first and sorts last: the ids and the names disagree.
    const zeta = suite(db, 'Zeta', 'es', cases(5));
    const alpha = suite(db, 'Alpha', 'es', cases(5));
    expect(languageGate(db, 'es'), 'both never run').toMatchObject({ reason: 'never_run', suite_id: alpha, suite: 'Alpha' });
    run(db, zeta, 'failed', { passed: 1 });
    run(db, alpha, 'failed', { passed: 2 });
    expect(languageGate(db, 'es'), 'both failed').toMatchObject({ reason: 'failing', suite_id: alpha, suite: 'Alpha', passed: 2, total: 5 });
    expect(languageStatuses(db).find((s) => s.code === 'es')!.suites.map((s) => s.name)).toEqual(['Alpha', 'Zeta']);
  });
});
