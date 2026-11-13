// FD-70's attack tests: the reputation routes' access classes, their 404s, and the logs of a full sync and post.
import { afterEach, describe, expect, it } from 'vitest';
import { seedConnectorsFromEnv } from '../src/connectors/seed.js';
import { REPUTATION_ROUTES, type ReviewView } from '../src/contracts.js';
import { createTeam } from '../src/conversations/teams.js';
import { runFullSync } from '../src/crm/sync.js';
import { REVIEW_REPLY_APPROVAL_SEED } from '../src/exceptions/approvals.js';
import { routeParts } from '../src/http.js';
import { MOCK_SIGNATURE_HEADER, MOCK_TIMESTAMP_HEADER, signMockWebhook } from '../src/integrations/contracts/mockProvider.js';
import { parseSettingsKey } from '../src/integrations/crypto.js';
import { realNowMs } from '../src/lib/clock.js';
import { dentrixModule } from '../src/mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../src/mocks/harness.js';
import { listReviewsOutbox } from '../src/mocks/messaging/outbox.js';
import { createReviewsModule, simulateReview } from '../src/mocks/reviews/module.js';
import { suggestPatients } from '../src/reputation/suggest.js';
import { seedWorkflows } from '../src/workflows/store.js';
import { ADMIN_ONLY, ANY_USER, PUBLIC, STAFF_MEMBER_ONLY } from './access.js';
import { authCookie, buildTestApp, captureLogger, fakeChatModel, freezeClock, seedAgent, testEnv, type TestApp } from './helpers.js';

let restore: (() => void) | null = null;
const apps: TestApp[] = [];
const up: RunningMocks[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.cleanup();
  for (const m of up.splice(0)) await m.close();
  restore?.();
  restore = null;
});

async function bare() {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  const t = await buildTestApp();
  apps.push(t);
  const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
  const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
  return {
    t,
    cookies: {
      none: null,
      owner: authCookie(t.app, t.db, { kind: 'owner' }),
      admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
      staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
    },
  };
}

describe('the reputation routes under attack', () => {
  it("every route's class matches access.ts", async () => {
    const { t, cookies } = await bare();
    const classOf = (route: (typeof REPUTATION_ROUTES)[number]): string[] =>
      Object.entries({ PUBLIC, ADMIN_ONLY, STAFF_MEMBER_ONLY, ANY_USER })
        .filter(([, list]) => list.includes(route))
        .map(([name]) => name);
    const expected: Record<string, Record<keyof typeof cookies, 'in' | 401 | 403>> = {
      ANY_USER: { none: 401, owner: 'in', admin: 'in', staff: 'in' },
      STAFF_MEMBER_ONLY: { none: 401, owner: 403, admin: 'in', staff: 'in' },
      ADMIN_ONLY: { none: 401, owner: 'in', admin: 'in', staff: 403 },
    };
    for (const route of REPUTATION_ROUTES) {
      const cls = classOf(route);
      expect(cls, route).toHaveLength(1);
      const want = expected[cls[0] as string];
      expect(want, route).toBeDefined();
      const { method, url } = routeParts(route);
      for (const [who, cookie] of Object.entries(cookies) as [keyof typeof cookies, string | null][]) {
        const res = await t.app.inject({ method, url: url.replace(':id', '999'), headers: cookie ? { cookie } : {}, ...(method === 'POST' ? { payload: {} } : {}) });
        const got = res.statusCode === 401 || res.statusCode === 403 ? res.statusCode : 'in';
        expect(got, `${route} as ${who}`).toBe(want![who]);
      }
    }
  });

  it('a 404 does not echo the id', async () => {
    const { t, cookies } = await bare();
    for (const [method, path, payload] of [
      ['POST', 'regenerate', undefined],
      ['POST', 'reply', { body: 'Thank you!', client_ref: 'w1' }],
      ['POST', 'dismiss', undefined],
      ['POST', 'suggestions', undefined],
      ['POST', 'follow-up', { patient_id: null }],
    ] as const) {
      for (const id of ['987654', '0', '-3', 'zz9twelve', '1e3', '%3Cb%3Ezz9%3C%2Fb%3E']) {
        const res = await t.app.inject({ method, url: `/api/reviews/${id}/${path}`, headers: { cookie: cookies.staff }, ...(payload ? { payload } : {}) });
        expect(res.statusCode, `${path} ${id}`).toBe(404);
        expect(res.json()).toEqual({ error: 'not_found' });
        expect(res.body).not.toMatch(/987654|zz9/);
      }
    }
  });

  it('logs from a full sync and post hold no author or text', async () => {
    restore = freezeClock('2026-11-10T17:00:00.000Z');
    const mocks = await startMocks({ modules: [dentrixModule, createReviewsModule({ pollMs: 60_000 })] });
    up.push(mocks);
    const captured = captureLogger();
    const DRAFT = 'Thank you for letting us know. Brightwater would welcome a call from you.';
    const env = testEnv({
      SEED_CONNECTORS: 'mocks',
      MOCKS_URL: mocks.url,
      MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
      MOCK_REVIEWS_TOKEN: mocks.token('reviews'),
      MOCK_REVIEWS_WEBHOOK_SECRET: mocks.ctx.secret('MOCK_REVIEWS_WEBHOOK_SECRET'),
    });
    const t = await buildTestApp({ env, log: captured.log, chatModel: fakeChatModel(() => ({ content: DRAFT, tool_calls: [] })) });
    apps.push(t);
    seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
    t.deps.connectors.reload();
    expect((await runFullSync(t.deps)).ok).toBe(true);
    createTeam(t.db, { key: 'front_office', name: 'Front Office' });
    seedWorkflows(t.db, 'atlantic', [REVIEW_REPLY_APPROVAL_SEED]);
    const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
    const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
    const as = (id: number, role: 'admin' | 'staff') => authCookie(t.app, t.db, { kind: 'staff', staff_id: id, role });
    const call = (url: string, cookie: string, payload: object = {}) => t.app.inject({ method: 'POST', url, headers: { cookie }, payload });

    // The first sync of the 799.
    expect((await call('/api/reviews/sync', as(admin.id, 'admin'))).statusCode).toBe(200);
    // A new 2★ review, by the platforms' signed webhook, then the sync it nudges.
    const fresh = simulateReview(mocks.ctx, { platform: 'google', author: 'Pellinore T.', rating: 2, body: 'Zebracake waited an hour; the receptionist was rude.' });
    const raw = JSON.stringify(listReviewsOutbox(mocks.ctx).at(-1)!.event);
    const ts = realNowMs();
    const hook = await t.app.inject({
      method: 'POST',
      url: '/webhooks/connectors/reviews/mock',
      headers: { 'content-type': 'application/json', [MOCK_TIMESTAMP_HEADER]: String(ts), [MOCK_SIGNATURE_HEADER]: signMockWebhook(env.MOCK_REVIEWS_WEBHOOK_SECRET as string, ts, raw) },
      payload: raw,
    });
    expect(hook.json()).toEqual({ ok: true });
    expect((await call('/api/reviews/sync', as(admin.id, 'admin'))).statusCode).toBe(200);
    const id = t.db.prepare('SELECT id FROM reviews WHERE external_id = ?').pluck().get(fresh.id) as number;

    // A draft and a post.
    expect((await call(`/api/reviews/${id}/regenerate`, as(staff.id, 'staff'))).statusCode).toBe(200);
    const posted = await call(`/api/reviews/${id}/reply`, as(staff.id, 'staff'), { body: DRAFT, client_ref: 'w1' });
    expect((posted.json() as { review: ReviewView }).review.state).toBe('replied');

    // A suggestion and a follow-up with the pick, on a seeded review named after a patient.
    const named = (t.db.prepare('SELECT id FROM reviews ORDER BY posted_at DESC LIMIT 300').pluck().all() as number[]).find((r) => suggestPatients(t.db, r).length > 0)!;
    expect(named).toBeDefined();
    const asked = await call(`/api/reviews/${named}/suggestions`, as(staff.id, 'staff'));
    const pick = (asked.json() as { suggestions: { patient_id: string; name: string }[] }).suggestions[0]!;
    expect((await call(`/api/reviews/${named}/follow-up`, as(staff.id, 'staff'), { patient_id: pick.patient_id })).statusCode).toBe(200);

    const logs = captured.text();
    expect(logs).toContain('reviews synced');
    expect(logs).toContain('review reply posted');
    const words = [
      ...(t.db.prepare('SELECT author FROM reviews').pluck().all() as string[]),
      ...(t.db.prepare('SELECT body FROM reviews').pluck().all() as string[]).filter((b) => b.length >= 12),
      ...(t.db.prepare('SELECT reply_body FROM reviews WHERE reply_body IS NOT NULL').pluck().all() as string[]).filter((b) => b.length >= 12),
      DRAFT,
      'Zebracake',
      'Pellinore',
      pick.name,
      pick.patient_id,
    ];
    const leaked = [...new Set(words)].filter((w) => logs.includes(w));
    expect(leaked).toEqual([]);
  });
});
