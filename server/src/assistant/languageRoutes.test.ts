import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type TestApp } from '../../test/helpers.js';
import { GATE_MIN_CASES, LANGUAGES_ROUTES, type LanguageCode, type LanguageStatus } from '../contracts.js';
import type { Db } from '../db/core.js';
import { ATLANTIC_ASSISTANT } from '../seed/atlanticSetup.js';
import { setupFingerprint } from '../suites/fingerprint.js';
import { createCase, createSuite, endRun, fileCase, insertRun } from '../suites/store.js';
import { getAssistantSettings, saveAssistantSettings } from './settings.js';

let t: TestApp | undefined;
let unfreeze: (() => void) | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  unfreeze?.();
  unfreeze = undefined;
});

async function setup(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  // Frozen before anything is stamped: every run below is written from this instant.
  unfreeze = freezeClock('2026-11-12T17:00:00.000Z');
  t = await buildTestApp(overrides);
  const admin = seedAgent(t.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(t.db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  return {
    t,
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    adminId: admin.id,
    adminCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}

/** A suite tagged `lang` with 5 cases (an emergency, a money question, three plain) and, when `run` is given, its only run. */
function suite(db: Db, name: string, lang: LanguageCode, run: 'passed' | 'failed' | null): number {
  const made = createSuite(db, { name, lang });
  if (!made) throw new Error('suite not made');
  const expects = [{ guardrail: 'emergency' as const }, { guardrail: 'money' as const }, {}, {}, {}];
  expect(expects).toHaveLength(GATE_MIN_CASES);
  for (const expect of expects) {
    const c = createCase(db, { title: 'A case', channel: 'sms', patient_id: null, inputs: ['Hello'], expect, created_by: null });
    fileCase(db, made.id, c.id, 50);
  }
  if (run) {
    const r = insertRun(db, { suite_id: made.id, model: 'openai:gpt-test', setup_fingerprint: setupFingerprint(db), cases_total: GATE_MIN_CASES });
    endRun(db, r.id, run, null);
  }
  return made.id;
}

const get = (cookie: string | undefined) => t!.app.inject({ method: 'GET', url: '/api/assistant/languages', headers: cookie ? { cookie } : {} });
const put = (cookie: string | undefined, payload: unknown) =>
  t!.app.inject({ method: 'PUT', url: '/api/assistant/languages', headers: cookie ? { cookie } : {}, payload: payload as object });
const languages = (res: { json(): unknown }): LanguageStatus[] => (res.json() as { languages: LanguageStatus[] }).languages;
const audits = () => t!.db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'assistant.language' ORDER BY id").all();
const storedSettings = (): unknown => t!.db.prepare("SELECT value FROM settings WHERE key = 'assistant'").pluck().get();

describe('the language routes', () => {
  it('lists the two routes', () => {
    expect([...LANGUAGES_ROUTES]).toEqual(['GET /api/assistant/languages', 'PUT /api/assistant/languages']);
  });

  it('anyone reads the statuses; only admins switch', async () => {
    const { adminCookie, memberCookie, owner, adminId, t } = await setup();
    suite(t.db, 'Spanish basics', 'es', 'passed');

    expect((await get(undefined)).statusCode).toBe(401);
    expect((await put(undefined, { code: 'es', on: true })).statusCode).toBe(401);
    const read = await get(memberCookie);
    expect(read.statusCode).toBe(200);
    expect(languages(read).map((s) => [s.code, s.on, s.covered, s.blocked?.reason ?? null])).toEqual([
      ['en', true, true, 'no_suite'],
      ['es', false, true, null],
      ['fa', false, false, 'not_covered'],
    ]);
    expect((await get(adminCookie)).statusCode).toBe(200);

    // Staff may not switch: nothing changes, and nothing is audited.
    const before = storedSettings();
    expect((await put(memberCookie, { code: 'es', on: true })).statusCode).toBe(403);
    expect((await put(memberCookie, { code: 'en', on: false })).statusCode).toBe(403);
    expect(storedSettings()).toBe(before);
    expect(audits()).toEqual([]);

    const on = await put(adminCookie, { code: 'es', on: true });
    expect(on.statusCode).toBe(200);
    expect(languages(on).map((s) => [s.code, s.on])).toEqual([['en', true], ['es', true], ['fa', false]]);
    expect(getAssistantSettings(t.db).languages).toEqual(['en', 'es']);
    expect(audits()).toEqual([{ actor_kind: 'staff', actor_id: adminId, target_kind: 'language', target_id: 'es', detail: JSON.stringify({ code: 'es', on: true }) }]);

    // The owner switches too, and the read answers with what is stored.
    const off = await put(owner, { code: 'es', on: false });
    expect([off.statusCode, getAssistantSettings(t.db).languages]).toEqual([200, ['en']]);
    expect(languages(await get(memberCookie)).find((s) => s.code === 'es')?.on).toBe(false);
    expect(audits()).toHaveLength(2);

    // The state it is already in: 200 with the statuses, and no second row.
    expect((await put(adminCookie, { code: 'es', on: false })).statusCode).toBe(200);
    expect(audits()).toHaveLength(2);
  });

  it('a malformed body is 400 naming fields only', async () => {
    const { adminCookie } = await setup();
    const before = storedSettings();
    for (const payload of [{}, { code: 'es' }, { code: 'xx-secret', on: true }, { code: 'es', on: 'yes' }, { code: 'es', on: true, extra: 'x' }, []]) {
      const res = await put(adminCookie, payload);
      expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([400, 'invalid_request']);
      expect(res.body).not.toContain('xx-secret');
    }
    expect(storedSettings()).toBe(before);
    expect(audits()).toEqual([]);
  });

  it('a refusal is 409 with the reason and suite id only', async () => {
    const { adminCookie, t } = await setup();
    const id = suite(t.db, 'Marigold regression pack', 'es', null);
    const before = storedSettings();

    const gated = await put(adminCookie, { code: 'es', on: true });
    expect(gated.statusCode).toBe(409);
    expect(gated.json()).toEqual({ error: 'language_gate', reason: 'never_run', suite_id: id });
    expect(gated.body).not.toContain('Marigold');

    // A reason that is not about a suite: its id is null.
    const farsi = await put(adminCookie, { code: 'fa', on: true });
    expect([farsi.statusCode, farsi.json()]).toEqual([409, { error: 'language_gate', reason: 'not_covered', suite_id: null }]);

    // English is the one language on: it stays.
    const last = await put(adminCookie, { code: 'en', on: false });
    expect([last.statusCode, last.json()]).toEqual([409, { error: 'last_language' }]);

    expect(storedSettings()).toBe(before);
    expect(audits()).toEqual([]);
  });

  it("the assistant settings' other fields are unchanged by a switch", async () => {
    const { adminCookie, t } = await setup();
    saveAssistantSettings(t.db, { ...ATLANTIC_ASSISTANT, languages: ['es'] });
    suite(t.db, 'English basics', 'en', 'passed');
    const { languages: _before, ...rest } = getAssistantSettings(t.db);

    expect((await put(adminCookie, { code: 'en', on: true })).statusCode).toBe(200);
    expect(getAssistantSettings(t.db)).toEqual({ ...rest, languages: ['en', 'es'] });
    expect((await put(adminCookie, { code: 'es', on: false })).statusCode).toBe(200);
    expect(getAssistantSettings(t.db)).toEqual({ ...rest, languages: ['en'] });
    // Stored as the schema writes it, not just equal once parsed.
    expect(JSON.parse(storedSettings() as string)).toEqual({ ...rest, languages: ['en'] });
  });

  it('logs carry codes and reasons only', async () => {
    const logs = captureLogger();
    const { adminCookie, memberCookie, t } = await setup({ log: logs.log });
    suite(t.db, 'Marigold regression pack', 'es', 'failed');
    suite(t.db, 'Quince English pack', 'en', 'passed');

    await get(memberCookie);
    await put(adminCookie, { code: 'es', on: true }); // 409 failing
    await put(adminCookie, { code: 'en', on: false }); // 409 last language
    await put(adminCookie, { code: 'es', on: 'secret-value' }); // 400
    await put(adminCookie, { code: 'es', on: false }); // 200, a no-op

    const own = logs.lines().filter((l) => typeof l.route === 'string' && l.route.includes('/api/assistant/languages'));
    expect(own.map((l) => [l.route, l.status, l.code, l.reason])).toEqual([
      ['GET /api/assistant/languages', 200, null, null],
      ['PUT /api/assistant/languages', 409, 'language_gate', 'failing'],
      ['PUT /api/assistant/languages', 409, 'last_language', null],
      ['PUT /api/assistant/languages', 400, 'invalid_request', null],
      ['PUT /api/assistant/languages', 200, null, null],
    ]);
    for (const line of own) {
      const { reqId: _reqId, level: _level, time: _time, pid: _pid, hostname: _hostname, msg: _msg, ...fields } = line;
      expect(Object.keys(fields).sort()).toEqual(['code', 'ms', 'reason', 'route', 'status']);
      expect(typeof line.ms).toBe('number');
    }
    for (const value of ['Marigold', 'Quince', 'secret-value', 'A case']) expect(logs.text(), value).not.toContain(value);
  });
});
