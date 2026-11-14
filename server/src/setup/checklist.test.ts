import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureLogger, freezeClock, makeDeps, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { ACTIONS } from '../actions/catalog.js';
import { saveGuardrailToggles, saveAssistantSettings, getAssistantSettings, DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import { saveCallbackHours } from '../callbacks/book.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import {
  CHECKLIST_ITEM_IDS,
  type CallbackHours,
  type ChecklistItemView,
  type PracticeProfile,
  type SetupChecklist,
} from '../contracts.js';
import { setPromiseTargets, getPromiseTargets } from '../conversations/promises.js';
import { createIntegration, setEnabled, setSecret } from '../integrations/store.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../practice/profile.js';
import { seedAtlanticInstall } from '../seed/atlantic.js';
import { seedSite } from '../site/seed.js';
import { setupFingerprint } from '../suites/fingerprint.js';
import { createSuite, endRun, insertRun } from '../suites/store.js';
import { createTrigger } from '../site/triggers.js';
import { seedWorkflows, setStatus } from '../workflows/store.js';
import { CHECKLIST_ITEMS, CHECKLIST_STEPS, setupChecklist } from './checklist.js';

// Tuesday 10:00 in Phoenix. Every fixed time below is written from this instant.
const NOW = '2026-11-10T17:00:00.000Z';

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

const itemsOf = (c: SetupChecklist): ChecklistItemView[] => c.steps.flatMap((s) => s.items);
const idsOf = (c: SetupChecklist): string[] => itemsOf(c).map((i) => i.id);
const doneIds = (c: SetupChecklist): string[] => itemsOf(c).filter((i) => i.done).map((i) => i.id);
const undoneIds = (c: SetupChecklist): string[] => itemsOf(c).filter((i) => !i.done).map((i) => i.id);
function item(deps: TestDeps, id: string): ChecklistItemView {
  const found = itemsOf(setupChecklist(deps)).find((i) => i.id === id);
  expect(found, `item ${id} is listed`).toBeDefined();
  return found as ChecklistItemView;
}

/** A channel integration of the mock providers, enabled, with its secrets made at run time. */
function addChannel(deps: TestDeps, channel: 'sms' | 'email' | 'voice'): void {
  const provider = { sms: 'mock_sms', email: 'mock_email', voice: 'mock_voice' }[channel];
  const config =
    channel === 'email'
      ? { base_url: 'http://127.0.0.1:9', from_address: 'frontdesk@example.com' }
      : { base_url: 'http://127.0.0.1:9', from_number: '+16025550100' };
  // The name is what an admin typed: it must never be the detail.
  const view = createIntegration(deps.db, { kind: 'channel', provider, role: channel, name: `Quillfeather ${channel} line`, config });
  const key = parseSettingsKey(deps.env.SETTINGS_KEY);
  setSecret(deps.db, key, view.id, 'api_key', randomBytes(16).toString('hex'));
  setSecret(deps.db, key, view.id, 'webhook_secret', randomBytes(16).toString('hex'));
  setEnabled(deps.db, view.id, true);
  deps.channels.reload();
}

function addWhatsApp(deps: TestDeps): void {
  const view = createIntegration(deps.db, { kind: 'channel', provider: 'whatsapp_business', role: 'whatsapp', name: 'WhatsApp line', config: {} });
  setEnabled(deps.db, view.id, true);
  deps.waSessions.views.set('business', { owner: 'business', status: 'linked', qr_data_url: null, linked_number: '+16025550100' });
  deps.channels.reload();
}

function seedMocks(deps: TestDeps): void {
  const tokens = Object.fromEntries(
    ['DENTRIX', 'ELIGIBILITY', 'PAYER_PORTAL', 'REFERRAL_NETWORK', 'REVIEWS', 'SOCIAL', 'VISIBILITY', 'ADS'].map((n) => [`MOCK_${n}_TOKEN`, randomBytes(16).toString('hex')]),
  );
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:9', ...tokens });
  seedConnectorsFromEnv(deps.db, env, parseSettingsKey(env.SETTINGS_KEY));
  deps.connectors.reload();
}

/** The platform's mirror row, as a sync writes it. */
function reviewPlatform(deps: TestDeps, over: { connected: boolean; url: string | null }): void {
  deps.db
    .prepare(
      `INSERT INTO review_platforms (key, name, connected, review_url, synced_at) VALUES ('google', 'Google', ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET connected = excluded.connected, review_url = excluded.review_url`,
    )
    .run(over.connected ? 1 : 0, over.url, NOW);
}
const REVIEW_URL = 'https://reviews.example.com/google/cedar/write';

const unpublishPages = (deps: TestDeps): void => void deps.db.prepare('UPDATE site_pages SET published = NULL').run();

const callbackHours = (teams: Record<string, string[][]>): CallbackHours => ({
  lead_minutes: 30,
  teams: Object.fromEntries(
    Object.entries(teams).map(([key, ranges]) => [key, { per_slot: 1, days: ranges.length === 0 ? {} : { mon: ranges.map(([from, to]) => [from!, to!] as [string, string]) } }]),
  ) as CallbackHours['teams'],
});

describe('setupChecklist', () => {
  it("a fresh install shows what is missing and nothing is done that isn't", () => {
    const deps = rig();
    const fresh = setupChecklist(deps);

    expect(fresh.steps.map((s) => [s.id, s.n, s.title])).toEqual([
      ['channels', 1, 'Connect channels'],
      ['teach', 2, 'Teach your assistant'],
      ['scenarios', 3, 'Build scenarios'],
      ['route', 4, 'Route and track'],
      ['reach', 5, 'Reach out'],
      ['prove', 6, 'Prove it'],
    ]);
    expect(fresh.steps.map((s) => s.items.length)).toEqual([5, 5, 4, 3, 3, 1]);
    // Only what a fresh database already holds: the default practice profile and the guardrails all on.
    expect(doneIds(fresh)).toEqual(['practice', 'guardrails']);
    expect(fresh.done).toBe(2);
    expect(fresh.total).toBe(20);
    expect(fresh.steps.map((s) => [s.done, s.total])).toEqual([
      [0, 4],
      [2, 5],
      [0, 4],
      [0, 3],
      [0, 3],
      [0, 1],
    ]);
    expect(fresh.next).toMatchObject({ id: 'webchat', label: 'Website chat on your site' });

    const by = (id: string) => itemsOf(fresh).find((i) => i.id === id)!;
    expect(by('sms')).toMatchObject({ done: false, detail: 'Not connected', optional: false, badge: null });
    expect(by('whatsapp')).toMatchObject({ done: false, detail: 'Not connected', optional: true, badge: 'no_baa' });
    expect(by('systems').detail).toBe('0 of 3 connected');
    expect(by('promises').detail).toBe('Using the defaults');
    expect(by('callbacks').detail).toBe('billing');
    expect(by('recall').detail).toBe('Off');
    expect(by('bubble').detail).toBe('0 on');
    expect(by('guardrails').detail).toBe('All on');
    expect(by('reviews').detail).toBe('requests off');
  });

  it('the Atlantic install after seeding is mostly done', () => {
    const deps = rig();
    seedAtlanticInstall(deps.db);
    seedWorkflows(deps.db, 'atlantic');
    seedSite(deps.db);
    seedMocks(deps);
    deps.channels.reload();
    const view = setupChecklist(deps);

    // The seed writes the staff, teams, persona, greetings, scenarios, knowledge, callback hours, the site's pages and
    // its website chat, and the mock connectors; it sends no texts, calls or email, has never been tried in the
    // Playground, stores no promise targets, has no review link and no suite has passed. WhatsApp is optional and
    // undone, and counts for nothing.
    expect(undoneIds(view)).toEqual(['sms', 'voice', 'email', 'whatsapp', 'playground', 'promises', 'bubble', 'reviews', 'prove']);
    expect(view.done).toBe(12);
    expect(view.total).toBe(20);
    expect(view.next).toMatchObject({ id: 'sms' });
    expect(itemsOf(view).find((i) => i.id === 'webchat')).toMatchObject({ done: true, detail: '7 pages' });
    expect(itemsOf(view).find((i) => i.id === 'callbacks')).toMatchObject({ done: true, detail: 'Set' });
    expect(itemsOf(view).find((i) => i.id === 'recall')).toMatchObject({ done: true, detail: 'On' });
  });

  it('an item follows its configuration both ways', () => {
    const deps = rig();

    // channels: the provider's catalog label, never the name an admin typed
    expect(item(deps, 'sms')).toMatchObject({ done: false, detail: 'Not connected' });
    addChannel(deps, 'sms');
    expect(item(deps, 'sms')).toMatchObject({ done: true, detail: 'Mock SMS' });
    deps.db.prepare("UPDATE integrations SET enabled = 0 WHERE role = 'sms'").run();
    deps.channels.reload();
    expect(item(deps, 'sms')).toMatchObject({ done: false, detail: 'Not connected' });
    deps.db.prepare("UPDATE integrations SET enabled = 1 WHERE role = 'sms'").run();
    deps.channels.reload();
    expect(item(deps, 'sms').done).toBe(true);
    addChannel(deps, 'voice');
    addChannel(deps, 'email');
    expect(item(deps, 'voice')).toMatchObject({ done: true, detail: 'Mock voice' });
    expect(item(deps, 'email')).toMatchObject({ done: true, detail: 'Mock email' });

    // guardrails
    expect(item(deps, 'guardrails')).toMatchObject({ done: true, detail: 'All on' });
    saveGuardrailToggles(deps.db, { off: ['off_topic'] });
    expect(item(deps, 'guardrails')).toMatchObject({ done: false, detail: '1 off' });
    saveGuardrailToggles(deps.db, { off: [] });
    expect(item(deps, 'guardrails')).toMatchObject({ done: true, detail: 'All on' });

    // webchat: the channel and a published page; the count is the published pages
    seedSite(deps.db);
    deps.channels.reload();
    expect(item(deps, 'webchat')).toMatchObject({ done: true, detail: '7 pages' });
    deps.db.prepare("UPDATE site_pages SET published = NULL WHERE key != 'home'").run();
    expect(item(deps, 'webchat')).toMatchObject({ done: true, detail: '1 page' });
    unpublishPages(deps);
    expect(item(deps, 'webchat').done).toBe(false);

    // systems: each of the three roles counts
    expect(item(deps, 'systems')).toMatchObject({ done: false, detail: '0 of 3 connected' });
    seedMocks(deps);
    expect(item(deps, 'systems')).toMatchObject({ done: true, detail: '3 of 3 connected' });
    deps.db.prepare("UPDATE integrations SET enabled = 0 WHERE role = 'payer_portal'").run();
    deps.connectors.reload();
    expect(item(deps, 'systems')).toMatchObject({ done: false, detail: '2 of 3 connected' });

    // promises: stored, not only the code default
    expect(item(deps, 'promises')).toMatchObject({ done: false, detail: 'Using the defaults' });
    setPromiseTargets(deps.db, getPromiseTargets(deps.db));
    expect(item(deps, 'promises')).toMatchObject({ done: true, detail: 'Saved' });

    // callbacks: billing needs a range on some day
    saveCallbackHours(deps.db, callbackHours({ billing: [] }));
    expect(item(deps, 'callbacks')).toMatchObject({ done: false, detail: 'billing' });
    saveCallbackHours(deps.db, callbackHours({ billing: [['09:00', '12:00']] }));
    expect(item(deps, 'callbacks')).toMatchObject({ done: true, detail: 'Set' });

    // recall: the workflow's status
    // (The Atlantic install, whose seed holds the workflows' teams and scenarios, switches recall on.)
    seedAtlanticInstall(deps.db);
    seedWorkflows(deps.db, 'atlantic');
    expect(item(deps, 'recall')).toMatchObject({ done: true, detail: 'On' });
    setStatus(deps.db, 'recall', 'off');
    expect(item(deps, 'recall')).toMatchObject({ done: false, detail: 'Off' });
    setStatus(deps.db, 'recall', 'on');
    expect(item(deps, 'recall')).toMatchObject({ done: true, detail: 'On' });

    // bubble: enabled triggers count
    expect(item(deps, 'bubble')).toMatchObject({ done: false, detail: '0 on' });
    const made = createTrigger(deps.db, { name: 'Welcome', page_id: null, message: 'Questions about a first visit? Ask us here.', delay_seconds: 8, hours: 'any', enabled: true }, null);
    expect(made.ok).toBe(true);
    expect(item(deps, 'bubble')).toMatchObject({ done: true, detail: '1 on' });
    if (made.ok) deps.db.prepare('UPDATE chat_triggers SET enabled = 0 WHERE id = ?').run(made.trigger.id);
    expect(item(deps, 'bubble')).toMatchObject({ done: false, detail: '0 on' });

    // reviews: a saved platform that is connected with a review URL; the detail follows the workflow
    expect(item(deps, 'reviews')).toMatchObject({ done: false, detail: 'requests off' });
    reviewPlatform(deps, { connected: false, url: REVIEW_URL });
    expect(item(deps, 'reviews').done).toBe(false);
    reviewPlatform(deps, { connected: true, url: REVIEW_URL });
    expect(item(deps, 'reviews')).toMatchObject({ done: true, detail: 'requests off' });
    setStatus(deps.db, 'review_requests', 'on');
    expect(item(deps, 'reviews')).toMatchObject({ done: true, detail: 'requests on' });
    reviewPlatform(deps, { connected: true, url: null });
    expect(item(deps, 'reviews')).toMatchObject({ done: false, detail: 'requests on' });
  });

  it('optional WhatsApp never counts', () => {
    const deps = rig();
    const before = setupChecklist(deps);
    expect(itemsOf(before).find((i) => i.id === 'whatsapp')).toMatchObject({ done: false, optional: true });

    addWhatsApp(deps);
    const after = setupChecklist(deps);
    expect(itemsOf(after).find((i) => i.id === 'whatsapp')).toMatchObject({ done: true, detail: 'WhatsApp Business', optional: true });
    expect(after.done).toBe(before.done);
    expect(after.total).toBe(before.total);
    expect(after.total).toBe(20);
    expect(after.steps[0]).toMatchObject({ done: before.steps[0]!.done, total: 4 });

    // Nor does it take the next item's place when it is the only one undone in its step.
    expect(after.next).toEqual(before.next);
  });

  it('next is the first undone counted item in step order', () => {
    const deps = rig();
    const fresh = setupChecklist(deps);
    expect(fresh.next).toEqual({ id: 'webchat', label: 'Website chat on your site', fix: { path: '/website', label: 'Website' } });

    seedSite(deps.db);
    deps.channels.reload();
    expect(setupChecklist(deps).next).toMatchObject({ id: 'sms', fix: { path: '/settings/integrations#ig-channels', label: 'Settings → Integrations' } });
    addChannel(deps, 'sms');
    addChannel(deps, 'voice');
    // whatsapp is optional and undone: skipped over
    expect(setupChecklist(deps).next).toMatchObject({ id: 'email' });
    addChannel(deps, 'email');
    // step 2: practice is already done; persona is the first undone
    expect(setupChecklist(deps).next).toMatchObject({ id: 'persona', fix: { path: '/assistant/setup#who', label: 'Setup → Who it is' } });

    // The Atlantic seed, the mocks, a stored promise, a review link and a bubble leave the Playground and the proof.
    seedAtlanticInstall(deps.db);
    seedWorkflows(deps.db, 'atlantic');
    seedMocks(deps);
    setPromiseTargets(deps.db, getPromiseTargets(deps.db));
    reviewPlatform(deps, { connected: true, url: REVIEW_URL });
    const trigger = createTrigger(deps.db, { name: 'Welcome', page_id: null, message: 'Questions about a first visit? Ask us here.', delay_seconds: 8, hours: 'any', enabled: true }, null);
    expect(trigger.ok).toBe(true);
    expect(setupChecklist(deps).next).toMatchObject({ id: 'playground', fix: { path: '/playground', label: 'Assistant → Playground' } });

    const session = deps.db
      .prepare("INSERT INTO playground_sessions (staff_id, channel, address, created_at, updated_at) VALUES (NULL, 'sms', '+16025550142', ?, ?)")
      .run(NOW, NOW).lastInsertRowid;
    deps.db.prepare("INSERT INTO playground_turns (session_id, outcome, steps, latency_ms, created_at) VALUES (?, 'replied', '[]', 10, ?)").run(session, NOW);
    expect(setupChecklist(deps).next).toMatchObject({ id: 'prove', fix: { path: '/assistant/tests', label: 'Assistant → Tests' } });

    const proven = (lang: 'en' | 'es'): void => {
      const suite = createSuite(deps.db, { name: `${lang} basics`, lang });
      const run = insertRun(deps.db, { suite_id: suite!.id, model: 'test-model', setup_fingerprint: setupFingerprint(deps.db), cases_total: 1 });
      endRun(deps.db, run.id, 'passed', null);
    };
    proven('en');
    proven('es');
    const all = setupChecklist(deps);
    expect(all.next).toBeNull();
    expect(all.done).toBe(all.total);
  });

  it("CHECKLIST_ITEM_IDS lists CHECKLIST_ITEMS' ids, in order", () => {
    expect(CHECKLIST_ITEMS.map((i) => i.id)).toEqual([...CHECKLIST_ITEM_IDS]);
    expect(CHECKLIST_ITEM_IDS).toHaveLength(21);
    // The steps' own order is the items' order: each item sits in the step the table puts it in.
    expect(CHECKLIST_STEPS.map((s) => s.id)).toEqual(['channels', 'teach', 'scenarios', 'route', 'reach', 'prove']);
    expect(CHECKLIST_ITEMS.map((i) => i.step)).toEqual([
      ...Array<string>(5).fill('channels'),
      ...Array<string>(5).fill('teach'),
      ...Array<string>(4).fill('scenarios'),
      ...Array<string>(3).fill('route'),
      ...Array<string>(3).fill('reach'),
      'prove',
    ]);
    expect(idsOf(setupChecklist(rig()))).toEqual([...CHECKLIST_ITEM_IDS]);
  });

  it('a check that throws is not done and logs only its id and class', () => {
    const logs = captureLogger();
    class BoomError extends Error {}
    const deps = rig({
      log: logs.log,
      connectors: {
        forRole: () => {
          throw new BoomError('Marigold-connector-detail');
        },
        status: () => [],
        reload: () => {},
        close: async () => {},
      } as never,
    });
    const view = setupChecklist(deps);

    // dentrix and systems both read the connector registry
    expect(itemsOf(view).find((i) => i.id === 'dentrix')).toMatchObject({ done: false, detail: "Couldn't check" });
    expect(itemsOf(view).find((i) => i.id === 'systems')).toMatchObject({ done: false, detail: "Couldn't check" });
    // the others still answer, and the totals still add up
    expect(doneIds(view)).toEqual(['practice', 'guardrails']);
    expect(view.total).toBe(20);

    const failed = logs.lines().filter((l) => l.msg === 'setup checklist item failed');
    expect(failed.map((l) => [l.item, l.err]).sort()).toEqual([
      ['dentrix', 'BoomError'],
      ['systems', 'BoomError'],
    ]);
    for (const line of failed) {
      const { reqId: _r, level: _l, time: _t, pid: _p, hostname: _h, msg: _m, ...fields } = line;
      expect(Object.keys(fields).sort()).toEqual(['err', 'item']);
    }
    expect(logs.text()).not.toContain('Marigold');
  });

  it('no network: connector calls and provider sends throw and the checklist still answers', async () => {
    const real = rig();
    addChannel(real, 'sms');
    addChannel(real, 'voice');
    addChannel(real, 'email');
    addWhatsApp(real);
    seedSite(real.db);
    seedMocks(real);
    real.channels.reload();

    const touched: string[] = [];
    const armed = {
      ...real,
      connectors: {
        ...real.connectors,
        forRole: (role: string) => {
          const client = (real.connectors.forRole as (r: string) => { call: unknown } | null)(role);
          return client === null ? null : { ...client, call: () => { touched.push(`call:${role}`); throw new Error('network is off'); } };
        },
      },
      channels: {
        ...real.channels,
        forChannel: (channel: string) => {
          const provider = (real.channels.forChannel as (c: string) => object | null)(channel);
          return provider === null ? null : { ...provider, send: () => { touched.push(`send:${channel}`); throw new Error('network is off'); } };
        },
      },
    } as unknown as TestDeps;

    const view = setupChecklist(armed);
    const by = (id: string) => itemsOf(view).find((i) => i.id === id)!;
    expect(by('webchat')).toMatchObject({ done: true, detail: '7 pages' });
    expect(by('sms')).toMatchObject({ done: true, detail: 'Mock SMS' });
    expect(by('voice')).toMatchObject({ done: true, detail: 'Mock voice' });
    expect(by('email')).toMatchObject({ done: true, detail: 'Mock email' });
    expect(by('whatsapp')).toMatchObject({ done: true, detail: 'WhatsApp Business' });
    const actions = Object.keys(ACTIONS).filter((n) => !['add_note', 'add_label', 'set_priority', 'hand_off', 'knowledge_lookup'].includes(n)).length;
    expect(by('dentrix')).toMatchObject({ done: true, detail: `${actions} actions available` });
    expect(by('systems')).toMatchObject({ done: true, detail: '3 of 3 connected' });
    expect(view.steps).toHaveLength(6);
    expect(view.total).toBe(20);
    expect(itemsOf(view).filter((i) => i.detail === "Couldn't check")).toEqual([]);
    expect(touched).toEqual([]);
  });

  it("an item reusing an FD-40 check reads done exactly when that check's configuration is in place", () => {
    const deps = rig();
    // The profile's own schema refuses a blank phone or address, so the open days are what can be taken away.
    const closed: PracticeProfile = {
      ...DEFAULT_PRACTICE_PROFILE,
      phone: '+16025550142',
      address: { ...DEFAULT_PRACTICE_PROFILE.address, line1: '1 Marigold Way' },
      hours: { ...DEFAULT_PRACTICE_PROFILE.hours, mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
    };
    savePracticeProfile(deps.db, closed);
    expect(item(deps, 'practice')).toMatchObject({ done: false, detail: 'No open day' });
    savePracticeProfile(deps.db, { ...closed, hours: { ...closed.hours, tue: { open: '09:00', close: '17:00' } } });
    expect(item(deps, 'practice')).toMatchObject({ done: true, detail: '1 open day' });
    savePracticeProfile(deps.db, closed);
    expect(item(deps, 'practice')).toMatchObject({ done: false, detail: 'No open day' });

    // persona reads two FD-40 checks: the name and job, and the person to ask for
    const s = getAssistantSettings(deps.db);
    saveAssistantSettings(deps.db, { ...s, name: 'Cedar Dental assistant', job: 'Booking and questions for Cedar Dental.' });
    expect(item(deps, 'persona')).toMatchObject({ done: false, detail: 'Still the default: human contact' });
    saveAssistantSettings(deps.db, { ...getAssistantSettings(deps.db), human_name: 'Rowan' });
    expect(item(deps, 'persona')).toMatchObject({ done: true, detail: 'Name and job set' });
    saveAssistantSettings(deps.db, { ...getAssistantSettings(deps.db), name: DEFAULT_ASSISTANT_SETTINGS.name });
    expect(item(deps, 'persona')).toMatchObject({ done: false, detail: 'Still the default: name' });
  });
});
