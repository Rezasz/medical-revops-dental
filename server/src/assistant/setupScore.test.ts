import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import type { AssistantSettings, PracticeProfile, SetupCheckView } from '../contracts.js';
import { createTeam, setTeamMembers } from '../conversations/teams.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { createDoc } from '../knowledge/store.js';
import { DEFAULT_PRACTICE_PROFILE, getPracticeProfile, savePracticeProfile } from '../practice/profile.js';
import { createSuite, endRun, insertRun } from '../suites/store.js';
import { setupFingerprint } from '../suites/fingerprint.js';
import { seedAgent } from '../../test/helpers.js';
import { ScenarioInput, upsertScenario } from './scenarios.js';
import { DEFAULT_ASSISTANT_SETTINGS, getAssistantSettings, saveAssistantSettings } from './settings.js';
import { SETUP_CHECKS, setupScore } from './setupScore.js';

// Tuesday 10:00 in Phoenix. Every fixed time below is written from this instant.
const NOW = '2026-11-10T17:00:00.000Z';
const DAY = 86_400_000;
const ago = (ms: number): string => new Date(Date.parse(NOW) - ms).toISOString();

let restore: (() => void) | undefined;
let rigs: { deps: TestDeps; tmp: TmpDb }[] = [];
beforeEach(() => {
  restore = freezeClock(NOW);
});
afterEach(async () => {
  restore?.();
  for (const r of rigs) {
    await r.deps.connectors.close();
    r.tmp.cleanup();
  }
  rigs = [];
});

function rig(overrides: Parameters<typeof makeDeps>[0] = {}): TestDeps {
  const { deps, tmp } = makeDeps(overrides);
  rigs.push({ deps, tmp });
  return deps;
}

const ids = (checks: SetupCheckView[]): string[] => checks.map((c) => c.id);
const doneIds = (checks: SetupCheckView[]): string[] => checks.filter((c) => c.done).map((c) => c.id);
function check(deps: TestDeps, id: string): SetupCheckView {
  const found = setupScore(deps).checks.find((c) => c.id === id);
  expect(found, `check ${id} is listed`).toBeDefined();
  return found as SetupCheckView;
}

const settings = (over: Partial<AssistantSettings> = {}): AssistantSettings => ({ ...structuredClone(DEFAULT_ASSISTANT_SETTINGS), ...over });
const scenario = (deps: TestDeps, key: string, over: Record<string, unknown> = {}): void => {
  upsertScenario(
    deps.db,
    ScenarioInput.parse({ key, title: `Title ${key}`, when_applies: 'Anything.', steps: '1. Answer.', policy: 'auto', team_key: null, ...over }),
  );
};
const allTeams = (deps: TestDeps, staffIds: number[]): void => {
  for (const key of ['front_office', 'billing', 'clinical']) {
    const team = createTeam(deps.db, { key, name: key });
    setTeamMembers(deps.db, team.id, staffIds.map((staff_id) => ({ staff_id })));
  }
};
const ORDER = ['persona', 'human', 'guidelines', 'greetings', 'practice', 'dentrix', 'channels', 'teams', 'scenarios', 'knowledge', 'playground', 'prove'];

function addChannel(deps: TestDeps, channel: 'sms' | 'email'): void {
  const view = createIntegration(deps.db, {
    kind: 'channel',
    provider: channel === 'sms' ? 'mock_sms' : 'mock_email',
    role: channel,
    name: `Mock ${channel}`,
    config: channel === 'sms' ? { base_url: 'http://127.0.0.1:9', from_number: '+16025550100' } : { base_url: 'http://127.0.0.1:9', from_address: 'frontdesk@example.com' },
  });
  const key = parseSettingsKey(deps.env.SETTINGS_KEY);
  // Stand-ins made at run time, not credentials.
  setSecret(deps.db, key, view.id, 'api_key', randomBytes(16).toString('hex'));
  setSecret(deps.db, key, view.id, 'webhook_secret', randomBytes(16).toString('hex'));
  setEnabled(deps.db, view.id, true);
  deps.channels.reload();
}

function playgroundTurn(deps: TestDeps, createdAt: string): void {
  const session = deps.db
    .prepare("INSERT INTO playground_sessions (staff_id, channel, address, created_at, updated_at) VALUES (NULL, 'sms', '+16025550142', ?, ?)")
    .run(createdAt, createdAt).lastInsertRowid;
  deps.db
    .prepare("INSERT INTO playground_turns (session_id, outcome, steps, latency_ms, created_at) VALUES (?, 'replied', '[]', 10, ?)")
    .run(session, createdAt);
}

function passedRun(deps: TestDeps, suiteId: number, fingerprint: string): void {
  const run = insertRun(deps.db, { suite_id: suiteId, model: 'test-model', setup_fingerprint: fingerprint, cases_total: 1 });
  endRun(deps.db, run.id, 'passed', null);
}

describe('setupScore', () => {
  it('a fresh install scores only what is there, and each check turns done when its configuration is', async () => {
    const deps = rig();
    const fresh = setupScore(deps);
    expect(ids(fresh.checks)).toEqual(ORDER);
    // The default setup already has four guidelines, and the default profile is open Monday to Friday.
    expect(doneIds(fresh.checks)).toEqual(['guidelines', 'practice']);
    expect(fresh.score).toBe(15);
    expect(fresh.max).toBe(100);

    // persona: both name and job must leave the default
    saveAssistantSettings(deps.db, settings({ name: 'Cedar Dental assistant' }));
    expect(check(deps, 'persona').done).toBe(false);
    saveAssistantSettings(deps.db, settings({ name: 'Cedar Dental assistant', job: 'Booking and questions for Cedar Dental.' }));
    expect(check(deps, 'persona').done).toBe(true);

    // human
    expect(check(deps, 'human').done).toBe(false);
    saveAssistantSettings(deps.db, { ...getAssistantSettings(deps.db), human_name: 'Rowan' });
    expect(check(deps, 'human').done).toBe(true);

    // guidelines: at least two
    saveAssistantSettings(deps.db, { ...getAssistantSettings(deps.db), guidelines: ['Short and plain.'] });
    expect(check(deps, 'guidelines')).toMatchObject({ done: false, detail: '1 of 2 needed' });
    saveAssistantSettings(deps.db, { ...getAssistantSettings(deps.db), guidelines: ['Short and plain.', 'One question at a time.'] });
    expect(check(deps, 'guidelines')).toMatchObject({ done: true, detail: '2 guidelines' });

    // greetings: each of the three must differ
    const current = getAssistantSettings(deps.db);
    saveAssistantSettings(deps.db, { ...current, greetings: { ...current.greetings, text: "Hi, this is Cedar's virtual assistant." } });
    expect(check(deps, 'greetings')).toMatchObject({ done: false, detail: 'Still the default: chat, after hours' });
    saveAssistantSettings(deps.db, {
      ...current,
      greetings: { text: "Hi, this is Cedar's virtual assistant.", chat: "Hi, I'm Cedar's virtual assistant.", after_hours: "We're closed; Rowan will follow up." },
    });
    expect(check(deps, 'greetings').done).toBe(true);

    // practice: at least one open day
    const closed: PracticeProfile = { ...DEFAULT_PRACTICE_PROFILE, hours: { ...DEFAULT_PRACTICE_PROFILE.hours, mon: null, tue: null, wed: null, thu: null, fri: null } };
    savePracticeProfile(deps.db, closed);
    expect(check(deps, 'practice')).toMatchObject({ done: false, detail: 'No open day' });
    savePracticeProfile(deps.db, { ...closed, hours: { ...closed.hours, sat: { open: '09:00', close: '12:00' } } });
    expect(check(deps, 'practice')).toMatchObject({ done: true, detail: '1 open day' });

    // dentrix: a connector in the pms role; the count leaves out the built-ins every scenario gets
    expect(check(deps, 'dentrix')).toMatchObject({ done: false, detail: 'Not connected' });
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:9', MOCK_DENTRIX_TOKEN: randomBytes(16).toString('hex') });
    seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
    deps.connectors.reload();
    const dentrix = check(deps, 'dentrix');
    expect(dentrix.done).toBe(true);
    const { ACTIONS } = await import('../actions/catalog.js');
    const builtIn = ['add_note', 'add_label', 'set_priority', 'hand_off', 'knowledge_lookup'];
    for (const name of builtIn) expect(Object.keys(ACTIONS), name).toContain(name);
    const practiceActions = Object.keys(ACTIONS).filter((n) => !builtIn.includes(n)).length;
    expect(practiceActions).toBeGreaterThan(0);
    expect(dentrix.detail).toBe(`${practiceActions} actions available`);

    // channels: any of sms, whatsapp, email; the detail names the ones offered
    expect(check(deps, 'channels')).toMatchObject({ done: false, detail: 'None connected' });
    addChannel(deps, 'email');
    expect(check(deps, 'channels')).toMatchObject({ done: true, detail: 'email' });
    addChannel(deps, 'sms');
    expect(check(deps, 'channels')).toMatchObject({ done: true, detail: 'SMS, email' });

    // teams: every team the cards hand to exists and has someone active
    expect(check(deps, 'teams').done).toBe(false);
    allTeams(deps, [seedAgent(deps.db, { first_name: 'Oriel', last_name: 'Quast' }).id]);
    expect(check(deps, 'teams')).toMatchObject({ done: true, detail: '3 teams ready' });

    // scenarios: at least five enabled
    for (const key of ['s_one', 's_two', 's_three']) scenario(deps, key, { policy: 'auto' });
    scenario(deps, 's_four', { policy: 'draft' });
    expect(check(deps, 'scenarios')).toMatchObject({ done: false, detail: '3 auto · 1 draft · 0 human' });
    scenario(deps, 's_five', { policy: 'human', team_key: 'billing' });
    expect(check(deps, 'scenarios')).toMatchObject({ done: true, detail: '3 auto · 1 draft · 1 human' });

    // knowledge: an enabled document
    expect(check(deps, 'knowledge')).toMatchObject({ done: false, detail: 'No enabled document' });
    createDoc(deps.db, { title: 'Hours', source: 'text', source_name: null, body: 'Open Monday to Friday.', enabled: true, review_every_days: 180 }, null);
    expect(check(deps, 'knowledge')).toMatchObject({ done: true, detail: '1 enabled document' });

    // playground: a turn in the last 30 days
    expect(check(deps, 'playground').done).toBe(false);
    playgroundTurn(deps, ago(2 * DAY));
    expect(check(deps, 'playground').done).toBe(true);

    // prove: the one language on has a passing suite on this setup
    expect(check(deps, 'prove')).toMatchObject({ done: false, detail: 'Not yet proven: English' });
    const suite = createSuite(deps.db, { name: 'English basics', lang: 'en' });
    passedRun(deps, suite!.id, setupFingerprint(deps.db));
    expect(check(deps, 'prove')).toMatchObject({ done: true, detail: 'English proven' });

    const all = setupScore(deps);
    expect(doneIds(all.checks)).toEqual(ORDER);
    expect(all.score).toBe(100);
  });

  it('weights add to 100 and the score is the done weights', () => {
    expect(SETUP_CHECKS.map((c) => c.id)).toEqual(ORDER);
    expect(SETUP_CHECKS.map((c) => c.weight)).toEqual([10, 5, 5, 5, 10, 10, 10, 10, 10, 10, 5, 10]);
    expect(SETUP_CHECKS.reduce((sum, c) => sum + c.weight, 0)).toBe(100);

    const deps = rig();
    saveAssistantSettings(deps.db, settings({ name: 'Cedar assistant', job: 'Booking.', human_name: 'Rowan' }));
    scenario(deps, 'only_one');
    const { score, checks } = setupScore(deps);
    expect(checks.map((c) => c.weight)).toEqual(SETUP_CHECKS.map((c) => c.weight));
    // persona 10 + human 5 + guidelines 5 + practice 10
    expect(doneIds(checks)).toEqual(['persona', 'human', 'guidelines', 'practice']);
    expect(score).toBe(30);
    expect(score).toBe(checks.filter((c) => c.done).reduce((sum, c) => sum + c.weight, 0));
    // The fix links are the ones the plan names; the two that nothing in the app fixes yet are null.
    expect(Object.fromEntries(checks.map((c) => [c.id, c.fix?.path ?? null]))).toEqual({
      persona: '/assistant/setup#who',
      human: '/assistant/setup#who',
      guidelines: '/assistant/setup#who',
      greetings: '/assistant/setup#greetings',
      practice: '/assistant/setup#practice',
      dentrix: null,
      channels: null,
      teams: '/settings/inbox#teams',
      scenarios: '/assistant/scenarios',
      knowledge: '/assistant/knowledge',
      playground: '/playground',
      prove: '/assistant/tests',
    });
  });

  it('the playground check counts a turn up to the clock and not older than 30 days', () => {
    const deps = rig();
    playgroundTurn(deps, ago(30 * DAY + 60_000));
    expect(check(deps, 'playground').done).toBe(false);
    playgroundTurn(deps, ago(30 * DAY - 60_000));
    expect(check(deps, 'playground').done).toBe(true);
  });

  it('the teams check names a card\'s team that does not exist', () => {
    const deps = rig();
    const staff = seedAgent(deps.db, { first_name: 'Oriel', last_name: 'Quast' });
    // front_office and clinical exist; billing does not, and only the always-on cards hand to it.
    for (const key of ['front_office', 'clinical']) setTeamMembers(deps.db, createTeam(deps.db, { key, name: key }).id, [{ staff_id: staff.id }]);
    expect(check(deps, 'teams')).toMatchObject({ done: false, detail: 'No team: billing' });
    // A scenario handing to a team that is gone is named too, after the cards' key, in key order.
    const gone = createTeam(deps.db, { key: 'recall', name: 'Recall' });
    scenario(deps, 'recall_calls', { team_key: 'recall' });
    deps.db.prepare('DELETE FROM teams WHERE id = ?').run(gone.id);
    expect(check(deps, 'teams').detail).toBe('No team: billing, recall');
    createTeam(deps.db, { key: 'billing', name: 'billing' });
    expect(check(deps, 'teams').detail).toBe('No team: recall · No active member: billing');
  });

  it('the teams check wants an active member, and ignores a disabled scenario', () => {
    const deps = rig();
    const gone = seedAgent(deps.db, { first_name: 'Pell', last_name: 'Ruddock', active: false });
    const here = seedAgent(deps.db, { first_name: 'Oriel', last_name: 'Quast' });
    allTeams(deps, [here.id]);
    expect(check(deps, 'teams').done).toBe(true);

    // billing is left with only a member who is no longer active
    const billing = deps.db.prepare("SELECT id FROM teams WHERE key = 'billing'").pluck().get() as number;
    setTeamMembers(deps.db, billing, [{ staff_id: gone.id }]);
    expect(check(deps, 'teams')).toMatchObject({ done: false, detail: 'No active member: billing' });
    setTeamMembers(deps.db, billing, [{ staff_id: gone.id }, { staff_id: here.id }]);
    expect(check(deps, 'teams').done).toBe(true);

    // A switched-off scenario that hands to a missing team (or to one nobody staffs) does not count.
    const ghost = createTeam(deps.db, { key: 'ghost', name: 'Ghost' });
    scenario(deps, 'off_one', { team_key: 'ghost', enabled: false });
    deps.db.prepare('DELETE FROM teams WHERE id = ?').run(ghost.id);
    expect(check(deps, 'teams').done).toBe(true);
    const empty = createTeam(deps.db, { key: 'empty', name: 'Empty' });
    scenario(deps, 'off_two', { team_key: 'empty', enabled: false });
    expect(empty.key).toBe('empty');
    expect(check(deps, 'teams').done).toBe(true);
    // Switched on, the same scenario counts.
    scenario(deps, 'off_two', { team_key: 'empty', enabled: true });
    expect(check(deps, 'teams')).toMatchObject({ done: false, detail: 'No active member: empty' });
  });

  it('the knowledge check wants an enabled document and none out of date, and ignores a disabled one', () => {
    const deps = rig();
    const doc = { title: 'Hours', source: 'text' as const, source_name: null, body: 'Open Monday to Friday.', review_every_days: 90 as const };
    // Only a disabled document: nothing enabled.
    createDoc(deps.db, { ...doc, enabled: false }, null);
    expect(check(deps, 'knowledge')).toMatchObject({ done: false, detail: 'No enabled document' });
    const made = createDoc(deps.db, { ...doc, title: 'Insurance', enabled: true }, null);
    if (made === 'full') throw new Error('full');
    expect(check(deps, 'knowledge').done).toBe(true);

    // Out of date as the knowledge store computes it: reviewed 91 days ago on a 90-day cycle.
    deps.db.prepare('UPDATE knowledge_docs SET reviewed_at = ? WHERE id = ?').run(ago(91 * DAY), made.id);
    expect(check(deps, 'knowledge')).toMatchObject({ done: false, detail: '1 enabled document · 1 out of date' });
    // The same stale document switched off no longer counts against it, but then none is enabled.
    deps.db.prepare('UPDATE knowledge_docs SET enabled = 0 WHERE id = ?').run(made.id);
    expect(check(deps, 'knowledge').done).toBe(false);
    // A fresh enabled one beside a stale disabled one: done.
    createDoc(deps.db, { ...doc, title: 'Fees', enabled: true }, null);
    expect(check(deps, 'knowledge').done).toBe(true);
  });

  it('the prove check needs a passed run on the current setup for every language on, and goes undone when the setup changes', () => {
    const deps = rig();
    saveAssistantSettings(deps.db, settings({ languages: ['en', 'es'] }));
    const english = createSuite(deps.db, { name: 'English basics', lang: 'en' })!;
    const spanish = createSuite(deps.db, { name: 'Spanish basics', lang: 'es' })!;
    const untagged = createSuite(deps.db, { name: 'Anything', lang: null })!;

    // A suite with no language proves nothing.
    passedRun(deps, untagged.id, setupFingerprint(deps.db));
    expect(check(deps, 'prove')).toMatchObject({ done: false, detail: 'Not yet proven: English, Spanish' });

    // Two languages on, one proven: not done, and the other is named.
    passedRun(deps, english.id, setupFingerprint(deps.db));
    expect(check(deps, 'prove')).toMatchObject({ done: false, detail: 'Not yet proven: Spanish' });

    // A failed latest run does not prove it.
    const failed = insertRun(deps.db, { suite_id: spanish.id, model: 'test-model', setup_fingerprint: setupFingerprint(deps.db), cases_total: 1 });
    endRun(deps.db, failed.id, 'failed', null);
    expect(check(deps, 'prove').done).toBe(false);
    passedRun(deps, spanish.id, setupFingerprint(deps.db));
    expect(check(deps, 'prove')).toMatchObject({ done: true, detail: 'English, Spanish proven' });

    // The setup changes (a greeting is rewritten): the runs were made on the old one.
    const current = getAssistantSettings(deps.db);
    saveAssistantSettings(deps.db, { ...current, job: 'A different job line.' });
    expect(check(deps, 'prove')).toMatchObject({ done: false, detail: 'Not yet proven: English, Spanish' });

    // Re-run on the new setup: proven again; the profile is part of the setup too.
    passedRun(deps, english.id, setupFingerprint(deps.db));
    passedRun(deps, spanish.id, setupFingerprint(deps.db));
    expect(check(deps, 'prove').done).toBe(true);
    savePracticeProfile(deps.db, { ...getPracticeProfile(deps.db), name: 'Cedar Dental' });
    expect(check(deps, 'prove').done).toBe(false);
  });

  it('the channels check reads the store: an enabled channel row counts, a disabled one does not, and WhatsApp wants a linked session', () => {
    // The channel registry caches its providers until reload(), so asking it would miss these changes; a read of the
    // integrations table sees each one at once.
    const deps = rig();
    const sms = createIntegration(deps.db, { kind: 'channel', provider: 'mock_sms', role: 'sms', name: 'Mock sms', config: { base_url: 'http://127.0.0.1:9', from_number: '+16025550100' } });
    expect(check(deps, 'channels')).toMatchObject({ done: false, detail: 'None connected' });

    setEnabled(deps.db, sms.id, true);
    expect(check(deps, 'channels')).toMatchObject({ done: true, detail: 'SMS' });
    setEnabled(deps.db, sms.id, false);
    expect(check(deps, 'channels')).toMatchObject({ done: false, detail: 'None connected' });

    const wa = createIntegration(deps.db, { kind: 'channel', provider: 'whatsapp_business', role: 'whatsapp', name: 'Business line', config: {} });
    expect(check(deps, 'channels').done).toBe(false);
    setEnabled(deps.db, wa.id, true);
    expect(check(deps, 'channels')).toMatchObject({ done: false, detail: 'None connected' });
    deps.waSessions.views.set('business', { owner: 'business', status: 'linked', qr_data_url: null, linked_number: '+16025550101' });
    expect(check(deps, 'channels')).toMatchObject({ done: true, detail: 'WhatsApp' });
    setEnabled(deps.db, sms.id, true);
    expect(check(deps, 'channels')).toMatchObject({ done: true, detail: 'SMS, WhatsApp' });
    setEnabled(deps.db, wa.id, false);
    expect(check(deps, 'channels')).toMatchObject({ done: true, detail: 'SMS' });
  });

  it('a failing check counts as not done and logs only its id', () => {
    const logs = captureLogger();
    const secret = 'Marigold-secret-message';
    class CheckBoom extends Error {}
    const deps = rig({
      log: logs.log,
      connectors: {
        forRole: () => {
          throw new CheckBoom(secret);
        },
        status: () => [],
        reload: () => {},
        close: async () => {},
      } as unknown as TestDeps['connectors'],
    });

    const { checks, score } = setupScore(deps);
    expect(checks.find((c) => c.id === 'dentrix')).toMatchObject({ done: false, detail: "Couldn't check" });
    // The others still answer: guidelines and practice are done on a fresh install.
    expect(doneIds(checks)).toEqual(['guidelines', 'practice']);
    expect(score).toBe(15);

    const own = logs.lines().filter((l) => l.check !== undefined);
    expect(own).toHaveLength(1);
    const { reqId: _r, level: _l, time: _t, pid: _p, hostname: _h, msg: _m, ...fields } = own[0]!;
    expect(fields).toEqual({ check: 'dentrix', err: 'CheckBoom' });
    expect(logs.text()).not.toContain(secret);
  });
});

