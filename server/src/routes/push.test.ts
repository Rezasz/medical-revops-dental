import { createECDH, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { PushRecipient } from '../contracts.js';
import { recordInbound, updateConversation } from '../conversations/core.js';
import { listPushSubscriptions } from '../db/index.js';
import { authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
});

/** Keys shaped like a browser's PushSubscription.toJSON(). */
function browserSub(endpoint = `https://fcm.googleapis.com/fcm/send/${randomBytes(12).toString('base64url')}`) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}

async function setup() {
  t = await buildTestApp();
  const agent = seedAgent(t.db);
  const asAgent: PushRecipient = { role: 'agent', agent_id: agent.id };
  return {
    t,
    agent,
    asAgent,
    adminCookie: authCookie(t.app, t.db, { role: 'admin' }),
    agentCookie: authCookie(t.app, t.db, asAgent),
  };
}

describe('push routes need a signed-in user', () => {
  for (const r of [
    { method: 'GET', url: '/api/push/key' },
    { method: 'POST', url: '/api/push/subscribe', payload: browserSub() },
    { method: 'POST', url: '/api/push/unsubscribe', payload: { endpoint: 'https://fcm.googleapis.com/x' } },
    { method: 'POST', url: '/api/push/test' },
    { method: 'GET', url: '/api/badge' },
  ] as const) {
    it(`${r.method} ${r.url} signed out: 401`, async () => {
      const { t } = await setup();
      const res = await t.app.inject({ method: r.method, url: r.url, ...('payload' in r ? { payload: r.payload } : {}) });
      expect(res.statusCode).toBe(401);
      expect(t.db.prepare('SELECT COUNT(*) FROM push_subscriptions').pluck().get()).toBe(0);
    });
  }
});

describe('GET /api/push/key', () => {
  it('gives one stable public key, and the private key never reaches the settings API', async () => {
    const { t, adminCookie, agentCookie } = await setup();
    const a = (await t.app.inject({ method: 'GET', url: '/api/push/key', headers: { cookie: adminCookie } })).json<{ public_key: string }>();
    const b = (await t.app.inject({ method: 'GET', url: '/api/push/key', headers: { cookie: agentCookie } })).json<{ public_key: string }>();
    expect(a.public_key).toMatch(/^[A-Za-z0-9_-]{80,90}$/);
    expect(b.public_key).toBe(a.public_key);
    const stored = JSON.parse(t.db.prepare(`SELECT value FROM settings WHERE key = 'vapid_keys'`).pluck().get() as string) as { privateKey: string };
    const settings = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: adminCookie } });
    expect(settings.statusCode).toBe(200);
    expect(settings.body).not.toContain(stored.privateKey);
    expect(settings.body).not.toContain('vapid');
  });
});

describe('POST /api/push/subscribe', () => {
  it('stores the device under the signed-in user, whatever the body says', async () => {
    const { t, adminCookie, agentCookie, asAgent } = await setup();
    const mine = browserSub();
    const theirs = browserSub('https://web.push.apple.com/QGx3abc');
    const res = await t.app.inject({ method: 'POST', url: '/api/push/subscribe', headers: { cookie: agentCookie }, payload: { ...mine, role: 'admin' } });
    expect(res.statusCode).toBe(200);
    await t.app.inject({ method: 'POST', url: '/api/push/subscribe', headers: { cookie: adminCookie }, payload: theirs });
    expect(listPushSubscriptions(t.db, asAgent).map((s) => s.endpoint)).toEqual([mine.endpoint]);
    expect(listPushSubscriptions(t.db, { role: 'admin' }).map((s) => s.endpoint)).toEqual([theirs.endpoint]);
  });

  it('a browser that subscribes again under another sign-in moves to that user', async () => {
    const { t, adminCookie, agentCookie, asAgent } = await setup();
    const sub = browserSub();
    await t.app.inject({ method: 'POST', url: '/api/push/subscribe', headers: { cookie: adminCookie }, payload: sub });
    await t.app.inject({ method: 'POST', url: '/api/push/subscribe', headers: { cookie: agentCookie }, payload: sub });
    expect(listPushSubscriptions(t.db, { role: 'admin' })).toEqual([]);
    expect(listPushSubscriptions(t.db, asAgent).map((s) => s.endpoint)).toEqual([sub.endpoint]);
  });

  // Ten cases: the route allows 10 subscribes a minute.
  it('refuses any endpoint that is not a push service, and stores nothing', async () => {
    const { t, adminCookie } = await setup();
    for (const endpoint of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://evil.example.com/fcm/send/abc',
      'https://fcm.googleapis.com.evil.example.com/x',
      'https://evilfcm.googleapis.com/x',
      'https://user:pw@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/x',
      'https://notify.windows.com/x',
      'javascript:alert(1)',
    ]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/push/subscribe', headers: { cookie: adminCookie }, payload: browserSub(endpoint) });
      expect(res.statusCode, endpoint).toBe(400);
    }
    expect(t.db.prepare('SELECT COUNT(*) FROM push_subscriptions').pluck().get()).toBe(0);
  });

  it('a bad body names its fields only', async () => {
    const { t, adminCookie } = await setup();
    const res = await t.app.inject({ method: 'POST', url: '/api/push/subscribe', headers: { cookie: adminCookie }, payload: browserSub('https://evil.example.com/Zephyrine') });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_request', message: 'invalid: endpoint' });
  });

  it('accepts the push services of Chrome, Safari/iPhone, Firefox and Edge', async () => {
    const { t, adminCookie } = await setup();
    for (const endpoint of [
      'https://fcm.googleapis.com/fcm/send/c1',
      'https://web.push.apple.com/QGx3',
      'https://updates.push.services.mozilla.com/wpush/v2/g1',
      'https://wns2-db5p.notify.windows.com/w/?token=x',
    ]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/push/subscribe', headers: { cookie: adminCookie }, payload: browserSub(endpoint) });
      expect(res.statusCode, endpoint).toBe(200);
    }
    expect(listPushSubscriptions(t.db, { role: 'admin' })).toHaveLength(4);
  });

  it('refuses keys that are not base64url', async () => {
    const { t, adminCookie } = await setup();
    const sub = browserSub();
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      headers: { cookie: adminCookie },
      payload: { ...sub, keys: { ...sub.keys, auth: 'not base64 url!!' } },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /api/push/unsubscribe', () => {
  it("removes the caller's own device only", async () => {
    const { t, adminCookie, agentCookie } = await setup();
    const sub = browserSub();
    await t.app.inject({ method: 'POST', url: '/api/push/subscribe', headers: { cookie: adminCookie }, payload: sub });
    await t.app.inject({ method: 'POST', url: '/api/push/unsubscribe', headers: { cookie: agentCookie }, payload: { endpoint: sub.endpoint } });
    expect(listPushSubscriptions(t.db, { role: 'admin' })).toHaveLength(1);
    await t.app.inject({ method: 'POST', url: '/api/push/unsubscribe', headers: { cookie: adminCookie }, payload: { endpoint: sub.endpoint } });
    expect(listPushSubscriptions(t.db, { role: 'admin' })).toHaveLength(0);
  });
});

describe('POST /api/push/test', () => {
  it("notifies the caller's own devices and says how many took it", async () => {
    const { t, agentCookie, asAgent } = await setup();
    const res = await t.app.inject({ method: 'POST', url: '/api/push/test', headers: { cookie: agentCookie } });
    expect(res.json()).toEqual({ sent: 1 });
    expect(t.deps.notifier.sent).toEqual([{ to: asAgent, msg: expect.objectContaining({ tag: 'test', url: '/' }) }]);
  });
});

describe('GET /api/badge', () => {
  it("counts the caller's open inbox items, Mine plus Unassigned", async () => {
    const { t, adminCookie, agentCookie, agent } = await setup();
    const other = seedAgent(t.db, { role: 'admin' });
    const otherCookie = authCookie(t.app, t.db, { kind: 'staff', staff_id: other.id, role: 'admin' });
    const by = { kind: 'staff', id: other.id } as const;
    let n = 0;
    const thread = () =>
      recordInbound(t.db, { channel: 'sms', address: `+160255501${String(10 + (n += 1))}`, body: 'hello', provider_message_id: `b-${n}` }).conversation;
    const mine1 = thread();
    const mine2 = thread();
    const theirs = thread();
    const done = thread();
    thread();
    thread();
    updateConversation(t.db, mine1.id, { assignee_id: agent.id }, by);
    updateConversation(t.db, mine2.id, { assignee_id: agent.id }, by);
    updateConversation(t.db, theirs.id, { assignee_id: other.id }, by);
    updateConversation(t.db, done.id, { assignee_id: agent.id }, by);
    updateConversation(t.db, done.id, { status: 'resolved' }, by);
    const count = async (cookie: string) => (await t.app.inject({ method: 'GET', url: '/api/badge', headers: { cookie } })).json<{ count: number }>().count;
    // two of their own and the two nobody holds; the resolved one counts for nobody
    expect(await count(agentCookie)).toBe(4);
    // a staff admin's badge is their own too, not the whole inbox
    expect(await count(otherCookie)).toBe(3);
    // the owner holds no conversation: only the unassigned ones
    expect(await count(adminCookie)).toBe(2);
  });

  it('is zero with an empty inbox', async () => {
    const { t, adminCookie, agentCookie } = await setup();
    const count = async (cookie: string) => (await t.app.inject({ method: 'GET', url: '/api/badge', headers: { cookie } })).json<{ count: number }>().count;
    expect(await count(adminCookie)).toBe(0);
    expect(await count(agentCookie)).toBe(0);
  });
});
