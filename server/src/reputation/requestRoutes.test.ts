import { afterEach, describe, expect, it } from 'vitest';
import { setDemoOffsetMs } from '../lib/clock.js';
import { authCookie, buildTestApp, freezeClock, seedAgent, testCadence, testEnv, type TestApp } from '../../test/helpers.js';
import { recordAudit } from '../audit/index.js';
import type { ReviewLinkSettings, ReviewRequestsView } from '../contracts.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { createTeam } from '../conversations/teams.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { dentrixModule } from '../mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { createReviewsModule } from '../mocks/reviews/module.js';
import { insertWorkflow, seedWorkflows, setStatus } from '../workflows/store.js';
import { getReviewLinkSettings, REVIEW_REQUESTS_SEED } from './requests.js';
import { storeReviewPage } from './store.js';
import { syncReviews } from './sync.js';

const T0 = '2026-11-10T17:00:00.000Z';
const DAY = 86_400_000;
const GOOGLE = 'https://reviews.example.com/google/atlantic-dental/write';
let restore: (() => void) | null = null;
const up: RunningMocks[] = [];
const apps: TestApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.cleanup();
  for (const m of up.splice(0)) await m.close();
  restore?.();
  restore = null;
});

async function rig(opts: { seed?: boolean } = {}) {
  restore = freezeClock(T0);
  const mocks = await startMocks({ modules: [dentrixModule, createReviewsModule({ pollMs: 60_000 })] });
  up.push(mocks);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_REVIEWS_TOKEN: mocks.token('reviews') });
  const t = await buildTestApp({ env });
  apps.push(t);
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  t.deps.connectors.reload();
  createTeam(t.db, { key: 'front_office', name: 'Front Office' });
  if (opts.seed !== false) seedWorkflows(t.db, 'atlantic', [REVIEW_REQUESTS_SEED]);
  const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
  const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
  const cookies = {
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
  const call = (method: 'GET' | 'PUT', url: string, who: keyof typeof cookies = 'staff', payload?: unknown) =>
    t.app.inject({ method, url, headers: { cookie: cookies[who] }, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { t, call, admin };
}

const signal = () => AbortSignal.timeout(20_000);
const links = (r: Awaited<ReturnType<typeof rig>>) => getReviewLinkSettings(r.t.db);
const audit = (r: Awaited<ReturnType<typeof rig>>, action: string) =>
  r.t.db.prepare('SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = ? ORDER BY id').all(action);

describe('the review-request routes', () => {
  it('saving a disconnected platform is 400', async () => {
    const r = await rig();
    await syncReviews(r.t.deps, signal());
    const view = (await r.call('GET', '/api/review-requests', 'staff')).json() as ReviewRequestsView;
    expect(view.links).toEqual({ platforms: ['google'], rotate: false });

    // Staff may read, never save.
    const forbidden = await r.call('PUT', '/api/review-requests/links', 'staff', { platforms: ['yelp'], rotate: false });
    expect(forbidden.statusCode).toBe(403);

    // Zocdoc is not connected; Yelp is, but its mirror row has no review URL.
    const disconnected = await r.call('PUT', '/api/review-requests/links', 'admin', { platforms: ['google', 'zocdoc'], rotate: false });
    expect([disconnected.statusCode, disconnected.json()]).toEqual([400, { error: 'platform_unavailable' }]);
    r.t.db.prepare("UPDATE review_platforms SET review_url = NULL WHERE key = 'yelp'").run();
    const noUrl = await r.call('PUT', '/api/review-requests/links', 'admin', { platforms: ['yelp'], rotate: false });
    expect([noUrl.statusCode, noUrl.json()]).toEqual([400, { error: 'platform_unavailable' }]);
    expect(links(r)).toEqual({ platforms: ['google'], rotate: false });
    expect(audit(r, 'review_request.links')).toEqual([]);

    // A body that is not a link setting names its fields, and never echoes a value.
    const shapes: unknown[] = [
      { platforms: [], rotate: false },
      { platforms: ['google', 'facebook', 'healthgrades', 'yelp'], rotate: false },
      { platforms: ['google', 'google'], rotate: false },
      { platforms: ['nowhere'], rotate: false },
      { platforms: ['google'] },
      { platforms: ['google'], rotate: 'yes' },
      { platforms: ['google'], rotate: false, rating: 'low' },
    ];
    for (const body of shapes) {
      const res = await r.call('PUT', '/api/review-requests/links', 'admin', body);
      expect([res.statusCode, (res.json() as { error: string }).error], JSON.stringify(body)).toEqual([400, 'invalid_request']);
      expect(res.body).not.toMatch(/nowhere|yes|low/);
    }
    expect(links(r)).toEqual({ platforms: ['google'], rotate: false });

    // Connected platforms with a review URL save, in the order sent; the audit holds counts only.
    const saved = await r.call('PUT', '/api/review-requests/links', 'admin', { platforms: ['facebook', 'google'], rotate: true });
    expect(saved.statusCode).toBe(200);
    expect((saved.json() as ReviewRequestsView).links).toEqual({ platforms: ['facebook', 'google'], rotate: true } satisfies ReviewLinkSettings);
    expect(links(r)).toEqual({ platforms: ['facebook', 'google'], rotate: true });
    expect(audit(r, 'review_request.links')).toEqual([
      { actor_kind: 'staff', actor_id: r.admin.id, target_kind: 'workflow', target_id: 'review_requests', detail: '{"count":2,"rotate":true}' },
    ]);
    // The preview follows the first saved link.
    expect((saved.json() as ReviewRequestsView).preview.sms).toContain('https://reviews.example.com/facebook/atlantic-dental/write');
  });

  it("the view's stats are counts only", async () => {
    const r = await rig();
    const db = r.t.db;
    await syncReviews(r.t.deps, signal());
    const get = async () => (await r.call('GET', '/api/review-requests', 'staff')).json() as ReviewRequestsView;

    // Off: the workflow's own banner, no switch-on time, and nothing to count since it.
    const off = await get();
    expect(off.workflow).toEqual({
      key: 'review_requests',
      status: 'off',
      banner: "Doctible already sends review requests for this practice. Turn this on only after Doctible's are switched off, so no patient gets two.",
      on_since: null,
    });
    expect(off.stats).toEqual({ sent_30d: 0, replied_30d: 0, new_reviews_since_on: null });
    // The preview is the first step's text for an invented first name and the first saved link.
    expect(off.preview).toEqual({
      sms: `Hi Alex, thank you for visiting Atlantic Dental today. If you have a minute, a review helps others find us: ${GOOGLE} Or just reply to this message to tell us privately how we did. Reply STOP to opt out.`,
      email_subject: 'How was your visit to Atlantic Dental?',
    });

    // Runs and sends on the workflow: 3 sends and 2 replies in the last 30 days, and some older.
    const wf = db.prepare("SELECT id FROM workflows WHERE key = 'review_requests'").pluck().get() as number;
    const at = (days: number): string => new Date(Date.parse(T0) - days * DAY).toISOString();
    const run = db.prepare(
      `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, state, replied_at, created_at, updated_at)
       VALUES (?, 'patient', ?, ?, ?, ?, 'active', ?, ?, ?)`,
    );
    const step = db.prepare(
      `INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, ?, 1, 1, 'message', 'sms', ?, ?, ?)`,
    );
    const people: { id: string; sentDaysAgo: number; repliedDaysAgo: number | null }[] = [
      { id: 'p_rr_1', sentDaysAgo: 1, repliedDaysAgo: 1 },
      { id: 'p_rr_2', sentDaysAgo: 5, repliedDaysAgo: 4 },
      { id: 'p_rr_3', sentDaysAgo: 29, repliedDaysAgo: null },
      { id: 'p_rr_4', sentDaysAgo: 31, repliedDaysAgo: 31 },
    ];
    for (const p of people) {
      const info = run.run(wf, p.id, p.id, `appt:${p.id}`, at(p.sentDaysAgo), p.repliedDaysAgo === null ? null : at(p.repliedDaysAgo), at(p.sentDaysAgo), at(p.sentDaysAgo));
      step.run(info.lastInsertRowid, 's1', `wf:${p.id}:s1:1`, 'sent', at(p.sentDaysAgo));
    }
    // Another workflow's send, yesterday, is not counted.
    const other = insertWorkflow(db, { key: 'wf_other', name: 'Other', description: '', pattern: 'cadence', kind: 'review', status: 'on', seeded: false, banner: null }, testCadence(), { kind: 'system' });
    const otherRun = run.run(other.id, 'p_rr_9', 'p_rr_9', 'appt:p_rr_9', at(1), at(1), at(1), at(1));
    step.run(otherRun.lastInsertRowid, 's1', 'wf:p_rr_9:s1:1', 'sent', at(1));

    // On: the switch time is the audit's `workflow.status` to on, and reviews posted since count.
    setStatus(db, 'review_requests', 'on');
    recordAudit(db, { actor: { kind: 'staff', id: r.admin.id }, action: 'workflow.status', target: { kind: 'workflow', id: 'review_requests' }, detail: { key: 'review_requests', to: 'on', count: 4 } });
    storeReviewPage(
      db,
      [
        { id: 'rv_before', seq: 900_001, platform: 'google', author: 'Zebracake Q.', rating: 5, body: 'Zebracake before the switch.', posted_at: new Date(Date.parse(T0) - 3_600_000).toISOString(), reply: null },
        { id: 'rv_at', seq: 900_002, platform: 'yelp', author: 'Marisol T.', rating: 2, body: 'Marisol at the switch.', posted_at: T0, reply: null },
        { id: 'rv_after', seq: 900_003, platform: 'google', author: 'Pell T.', rating: 5, body: 'Pell after the switch.', posted_at: new Date(Date.parse(T0) + 3_600_000).toISOString(), reply: null },
      ],
      900_003,
    );
    const res = await r.call('GET', '/api/review-requests', 'staff');
    const on = res.json() as ReviewRequestsView;
    expect(on.workflow.status).toBe('on');
    expect(on.workflow.on_since).not.toBeNull();
    expect(Math.abs(Date.parse(on.workflow.on_since as string) - Date.parse(T0))).toBeLessThan(120_000);
    expect(on.stats).toEqual({ sent_30d: 3, replied_30d: 2, new_reviews_since_on: 2 });

    // Counts only: the view holds no patient, no review, no name and nothing but its four parts.
    expect(Object.keys(on)).toEqual(['workflow', 'links', 'stats', 'preview']);
    expect(Object.keys(on.stats)).toEqual(['sent_30d', 'replied_30d', 'new_reviews_since_on']);
    expect(res.body).not.toMatch(/p_rr_|Zebracake|Marisol|Pell|appt:/);

    // Switched off again, the count since it is gone; a workflow that does not exist reads missing.
    setStatus(db, 'review_requests', 'off');
    expect((await get()).stats.new_reviews_since_on).toBeNull();
    const bare = await rig({ seed: false });
    const missing = (await bare.call('GET', '/api/review-requests', 'staff')).json() as ReviewRequestsView;
    expect(missing.workflow).toEqual({ key: 'review_requests', status: 'missing', banner: null, on_since: null });
    expect(missing.stats).toEqual({ sent_30d: 0, replied_30d: 0, new_reviews_since_on: null });
  });
  it('on_since follows the demo offset: the switch-on audit is real time, the view is practice time', async () => {
    const r = await rig();
    const db = r.t.db;
    await syncReviews(r.t.deps, signal());
    setStatus(db, 'review_requests', 'on');
    // The audit stamps real time (frozen at T0); the demo then jumps the practice three days ahead.
    recordAudit(db, { actor: { kind: 'staff', id: r.admin.id }, action: 'workflow.status', target: { kind: 'workflow', id: 'review_requests' }, detail: { key: 'review_requests', to: 'on', count: 1 } });
    setDemoOffsetMs(3 * DAY);
    const view = (await r.call('GET', '/api/review-requests', 'staff')).json() as ReviewRequestsView;
    expect(view.workflow.on_since).toBe('2026-11-13T17:00:00.000Z');
  });
});
