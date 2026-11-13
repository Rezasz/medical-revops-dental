// FD-75's attack tests: the content routes' access classes, approving a version the approver never saw, and the logs of
// generate, submit and consent. The consent run uses FD-7's mock Dentrix and messaging, the mirror synced, and the
// simulator's Sign photo consent. Names are invented; the mock's patients are chosen by query.
import { afterEach, describe, expect, it } from 'vitest';
import { seedChannelsFromEnv } from '../src/channels/seed.js';
import { seedConnectorsFromEnv } from '../src/connectors/seed.js';
import { CONTENT_ROUTES, type ContentItem } from '../src/contracts.js';
import { createTeam } from '../src/conversations/teams.js';
import { runFullSync } from '../src/crm/sync.js';
import { CONTENT_APPROVAL_SEED } from '../src/exceptions/approvals.js';
import { setOutreachPaused } from '../src/gate/gate.js';
import { routeParts } from '../src/http.js';
import { parseSettingsKey } from '../src/integrations/crypto.js';
import { dentrixModule } from '../src/mocks/dentrix/module.js';
import { startMocks, type RunningMocks } from '../src/mocks/harness.js';
import { messagingModule } from '../src/mocks/messaging/module.js';
import { simModule } from '../src/mocks/sim/routes.js';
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

const POST = { type: 'social_post', title: 'Check-up season', body: 'A bright smile starts with a check-up. #smile', visual: null, channels: ['instagram'], tags: [], featured_patient_id: null };

async function bare() {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  const t = await buildTestApp();
  apps.push(t);
  createTeam(t.db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(t.db, 'atlantic', [CONTENT_APPROVAL_SEED]);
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

describe('the content routes under attack', () => {
  it("every route's class matches access.ts", async () => {
    const { t, cookies } = await bare();
    const classOf = (route: (typeof CONTENT_ROUTES)[number]): string[] =>
      Object.entries({ PUBLIC, ADMIN_ONLY, STAFF_MEMBER_ONLY, ANY_USER })
        .filter(([, list]) => list.includes(route))
        .map(([name]) => name);
    const expected: Record<string, Record<keyof typeof cookies, 'in' | 401 | 403>> = {
      ANY_USER: { none: 401, owner: 'in', admin: 'in', staff: 'in' },
      STAFF_MEMBER_ONLY: { none: 401, owner: 403, admin: 'in', staff: 'in' },
    };
    for (const route of CONTENT_ROUTES) {
      const cls = classOf(route);
      expect(cls, route).toHaveLength(1);
      const want = expected[cls[0] as string];
      expect(want, route).toBeDefined();
      const { method, url } = routeParts(route);
      for (const [who, cookie] of Object.entries(cookies) as [keyof typeof cookies, string | null][]) {
        const res = await t.app.inject({ method, url: url.replace(':id', '999'), headers: cookie ? { cookie } : {}, ...(method === 'POST' || method === 'PUT' ? { payload: {} } : {}) });
        const got = res.statusCode === 401 || res.statusCode === 403 ? res.statusCode : 'in';
        expect(got, `${route} as ${who}`).toBe(want![who]);
      }
    }
  });

  it('a staff member cannot approve through a forged version', async () => {
    const { t, cookies } = await bare();
    const call = async (method: 'POST' | 'PUT' | 'GET', url: string, cookie: string, payload?: object) => {
      const res = await t.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
      return { status: res.statusCode, body: res.json() as { item: ContentItem; error?: string } };
    };
    const created = await call('POST', '/api/content', cookies.staff!, POST);
    expect(created.status).toBe(201);
    const made = created.body.item;
    const seen = (await call('POST', `/api/content/${made.id}/submit`, cookies.staff!)).body.item;
    expect(seen.status).toBe('in_review');
    // A version from the future, an old one, a string and none: refused, and the item is still in review.
    for (const version of [seen.version + 1, seen.version - 1]) expect(await call('POST', `/api/content/${made.id}/approve`, cookies.admin!, { version })).toEqual({ status: 409, body: { error: 'stale' } });
    expect((await call('POST', `/api/content/${made.id}/approve`, cookies.admin!, { version: String(seen.version) })).status).toBe(400);
    expect((await call('POST', `/api/content/${made.id}/approve`, cookies.admin!, {})).status).toBe(400);
    expect((await call('GET', `/api/content/${made.id}`, cookies.staff!)).body.item.status).toBe('in_review');
    // The text changes after the approver opened it (an edit and a resubmit): their version is stale.
    await call('PUT', `/api/content/${made.id}`, cookies.staff!, { ...POST, body: 'Another text. #smile', version: seen.version });
    const again = (await call('POST', `/api/content/${made.id}/submit`, cookies.staff!)).body.item;
    expect(again.status).toBe('in_review');
    expect(await call('POST', `/api/content/${made.id}/approve`, cookies.admin!, { version: seen.version })).toEqual({ status: 409, body: { error: 'stale' } });
    expect((await call('POST', `/api/content/${made.id}/approve`, cookies.admin!, { version: again.version })).body.item.status).toBe('approved');
  });

  it('logs from generate, submit and consent hold no body, brief or name', async () => {
    restore = freezeClock('2026-11-10T17:00:00.000Z');
    const captured = captureLogger();
    const mocks = await startMocks({ modules: [dentrixModule, messagingModule, simModule] });
    up.push(mocks);
    const secret = (n: string): string => mocks.ctx.secret(n);
    const env = testEnv({
      SEED_CONNECTORS: 'mocks',
      MOCKS_URL: mocks.url,
      MOCK_DENTRIX_TOKEN: mocks.token('dentrix'),
      MOCK_SMS_API_KEY: secret('MOCK_SMS_API_KEY'),
      MOCK_SMS_WEBHOOK_SECRET: secret('MOCK_SMS_WEBHOOK_SECRET'),
      MOCK_EMAIL_API_KEY: secret('MOCK_EMAIL_API_KEY'),
      MOCK_EMAIL_WEBHOOK_SECRET: secret('MOCK_EMAIL_WEBHOOK_SECRET'),
    });
    const DRAFT = 'Zephyrine smiles brighter with gentle care. #smile #care #phoenix';
    let n = 0;
    const model = fakeChatModel(() => ({ content: JSON.stringify({ title: 'Gentle care', body: n++ === 0 ? `${DRAFT} Only $49!` : DRAFT, visual: 'A calm room' }), tool_calls: [] }));
    const t = await buildTestApp({ env, log: captured.log, chatModel: model });
    apps.push(t);
    seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
    seedChannelsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
    t.deps.channels.reload();
    setOutreachPaused(t.db, false);
    expect((await runFullSync(t.deps)).ok).toBe(true);
    createTeam(t.db, { key: 'front_office', name: 'Front Office' });
    seedWorkflows(t.db, 'atlantic', [CONTENT_APPROVAL_SEED]);
    const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
    const cookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' });
    const call = async (url: string, payload: object = {}) => {
      const res = await t.app.inject({ method: 'POST', url, headers: { cookie }, payload });
      return { status: res.statusCode, body: res.json() as { item: ContentItem } };
    };
    const signed = new Set(mocks.store.list<{ patient_id: string; title: string }>('document').filter((d) => d.title === 'Photo and marketing consent').map((d) => d.patient_id));
    const p = (
      t.db
        .prepare("SELECT id, first_name, last_name, phone, email FROM crm_patients WHERE status = 'active' AND preferred_channel = 'sms' AND phone IS NOT NULL AND email IS NOT NULL ORDER BY id")
        .all() as { id: string; first_name: string; last_name: string; phone: string; email: string }[]
    ).find((x) => !signed.has(x.id))!;

    const BRIEF = 'Quillanthus brief about gentle care';
    const gen = await call('/api/content/generate', { type: 'social_post', brief: BRIEF, tone: 'warm', channels: ['instagram'], tags: [], from_review_id: null });
    expect(gen.status).toBe(201);
    // Feature the patient, submit (needs consent), ask for consent, sign it in the simulator, check again, approve.
    const id = gen.body.item.id;
    const featured = await t.app.inject({ method: 'PUT', url: `/api/content/${id}`, headers: { cookie }, payload: { ...POST, title: 'Gentle care', body: DRAFT, featured_patient_id: p.id, version: gen.body.item.version } });
    expect(featured.statusCode).toBe(200);
    expect((await call(`/api/content/${id}/submit`)).body.item.status).toBe('needs_consent');
    expect((await call(`/api/content/${id}/request-consent`, { client_ref: 'web-req-7' })).status).toBe(200);
    const sim = await fetch(`${mocks.url}/sim/api/patients/${p.id}/photo-consent`, { method: 'POST', headers: { authorization: `Bearer ${secret('MOCKS_SIMULATOR_TOKEN')}` } });
    expect(sim.status).toBe(204);
    const checked = await call(`/api/content/${id}/consent-check`);
    expect(checked.body.item.status).toBe('in_review');
    expect((await call(`/api/content/${id}/approve`, { version: checked.body.item.version })).body.item.status).toBe('approved');

    const logs = captured.text();
    for (const line of ['content generated', 'content consent requested', 'content approved']) expect(logs).toContain(line);
    const words = [DRAFT, 'Zephyrine', '$49', BRIEF, 'Quillanthus', p.first_name, p.last_name, p.phone, p.email, 'web-req-7', "We'd love to share your smile", 'Quarry'];
    expect(words.filter((w) => logs.includes(w))).toEqual([]);
  });
});
