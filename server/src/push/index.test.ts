import { afterEach, describe, expect, it } from 'vitest';
import type { PushRecipient } from '../contracts.js';
import { recordInbound, updateConversation } from '../conversations/core.js';
import { listPushSubscriptions, savePushSubscription, type Db } from '../db/index.js';
import { captureLogger, freezeClock, makeDeps, seedAgent, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { setDemoOffsetMs } from '../lib/clock.js';
import { allowedEndpoint, createNotifier, type PushSend, type PushTransport } from './index.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

function setup(log?: TestDeps['log']): TestDeps {
  const made = makeDeps(log ? { log } : {});
  tmp = made.tmp;
  return made.deps;
}

function device(db: Db, user: PushRecipient, endpoint: string): void {
  savePushSubscription(db, user, { endpoint, p256dh: 'BPk'.padEnd(87, 'a'), auth: 'q'.repeat(22) });
}

function recorder(fail: Record<string, number> = {}): PushTransport & { sends: PushSend[] } {
  const sends: PushSend[] = [];
  const t = async (s: PushSend) => {
    sends.push(s);
    const status = fail[s.sub.endpoint];
    if (status) throw Object.assign(new Error('Received unexpected response code'), { name: 'WebPushError', statusCode: status });
  };
  return Object.assign(t, { sends });
}

const MSG = { title: 'New lead', body: 'Sara · +971501234567', url: '/leads/7', tag: 'lead-7' };

describe('notifier', () => {
  it("sends to each of the user's devices, with the badge count and the VAPID subject from PUBLIC_URL", async () => {
    const deps = setup();
    device(deps.db, { role: 'admin' }, 'https://fcm.googleapis.com/fcm/send/a');
    device(deps.db, { role: 'admin' }, 'https://web.push.apple.com/b');
    const agent = seedAgent(deps.db);
    device(deps.db, { role: 'agent', agent_id: agent.id }, 'https://fcm.googleapis.com/fcm/send/agent');
    // One conversation nobody holds and one the agent holds: the badge is each recipient's Mine plus Unassigned.
    recordInbound(deps.db, { channel: 'sms', address: '+16025550111', body: 'hello', provider_message_id: 'n-1' });
    const held = recordInbound(deps.db, { channel: 'sms', address: '+16025550112', body: 'hello', provider_message_id: 'n-2' }).conversation;
    updateConversation(deps.db, held.id, { assignee_id: agent.id }, { kind: 'staff', id: agent.id });
    const t = recorder();
    const sent = await createNotifier(deps, t).notify({ role: 'admin' }, MSG);
    expect(sent).toBe(2);
    expect(t.sends.map((s) => s.sub.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/a', 'https://web.push.apple.com/b']);
    expect(JSON.parse(t.sends[0]!.payload)).toEqual({ ...MSG, badge: 1 });
    const toAgent = recorder();
    await createNotifier(deps, toAgent).notify({ role: 'agent', agent_id: agent.id }, MSG);
    expect(JSON.parse(toAgent.sends[0]!.payload)).toEqual({ ...MSG, badge: 2 });
    expect(t.sends[0]!.vapid.subject).toBe('https://prima.example.test');
    expect(t.sends[0]!.vapid.publicKey).toMatch(/^[A-Za-z0-9_-]{80,90}$/);
  });

  it('an agent gets only their own notifications, and none once deactivated', async () => {
    const deps = setup();
    const agent = seedAgent(deps.db);
    const other = seedAgent(deps.db);
    device(deps.db, { role: 'agent', agent_id: agent.id }, 'https://fcm.googleapis.com/fcm/send/mine');
    device(deps.db, { role: 'agent', agent_id: other.id }, 'https://fcm.googleapis.com/fcm/send/other');
    device(deps.db, { role: 'admin' }, 'https://fcm.googleapis.com/fcm/send/admin');
    const t = recorder();
    const notifier = createNotifier(deps, t);
    expect(await notifier.notify({ role: 'agent', agent_id: agent.id }, MSG)).toBe(1);
    expect(t.sends.map((s) => s.sub.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/mine']);
    deps.db.prepare('UPDATE agents SET active = 0 WHERE id = ?').run(agent.id);
    expect(await notifier.notify({ role: 'agent', agent_id: agent.id }, MSG)).toBe(0);
    expect(t.sends).toHaveLength(1);
  });

  it('an admin push reaches the owner and each active staff admin, not staff or inactive admins', async () => {
    const deps = setup();
    const boss = seedAgent(deps.db, { role: 'admin' });
    const spare = seedAgent(deps.db, { role: 'admin' });
    const gone = seedAgent(deps.db, { role: 'admin', active: false });
    const desk = seedAgent(deps.db, { role: 'staff' });
    device(deps.db, { role: 'admin' }, 'https://fcm.googleapis.com/fcm/send/owner');
    device(deps.db, { role: 'agent', agent_id: boss.id }, 'https://fcm.googleapis.com/fcm/send/boss-1');
    device(deps.db, { role: 'agent', agent_id: boss.id }, 'https://web.push.apple.com/boss-2');
    device(deps.db, { role: 'agent', agent_id: spare.id }, 'https://fcm.googleapis.com/fcm/send/spare');
    device(deps.db, { role: 'agent', agent_id: gone.id }, 'https://fcm.googleapis.com/fcm/send/gone');
    device(deps.db, { role: 'agent', agent_id: desk.id }, 'https://fcm.googleapis.com/fcm/send/desk');
    // One conversation nobody holds, one `boss` holds: the owner's count is 1, boss's is 2, spare's is 1.
    recordInbound(deps.db, { channel: 'sms', address: '+16025550121', body: 'hello', provider_message_id: 'adm-1' });
    const held = recordInbound(deps.db, { channel: 'sms', address: '+16025550122', body: 'hello', provider_message_id: 'adm-2' }).conversation;
    updateConversation(deps.db, held.id, { assignee_id: boss.id }, { kind: 'staff', id: boss.id });
    const t = recorder();
    const sent = await createNotifier(deps, t).notify({ role: 'admin' }, MSG);
    expect(sent).toBe(4);
    expect(t.sends.map((s) => [s.sub.endpoint, (JSON.parse(s.payload) as { badge: number }).badge])).toEqual([
      ['https://fcm.googleapis.com/fcm/send/owner', 1],
      ['https://fcm.googleapis.com/fcm/send/boss-1', 2],
      ['https://web.push.apple.com/boss-2', 2],
      ['https://fcm.googleapis.com/fcm/send/spare', 1],
    ]);
    // A staff push still reaches that one person's devices only.
    const alone = recorder();
    expect(await createNotifier(deps, alone).notify({ role: 'agent', agent_id: desk.id }, MSG)).toBe(1);
    expect(alone.sends.map((s) => s.sub.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/desk']);
  });

  it('a gone subscription (404/410) is deleted; a server error keeps it; the log has the host only', async () => {
    const cap = captureLogger();
    const deps = setup(cap.log);
    device(deps.db, { role: 'admin' }, 'https://fcm.googleapis.com/fcm/send/GONE-SECRET-PATH');
    device(deps.db, { role: 'admin' }, 'https://web.push.apple.com/BUSY-SECRET-PATH');
    device(deps.db, { role: 'admin' }, 'https://updates.push.services.mozilla.com/ok');
    const t = recorder({ 'https://fcm.googleapis.com/fcm/send/GONE-SECRET-PATH': 410, 'https://web.push.apple.com/BUSY-SECRET-PATH': 500 });
    expect(await createNotifier(deps, t).notify({ role: 'admin' }, MSG)).toBe(1);
    expect(listPushSubscriptions(deps.db, { role: 'admin' }).map((s) => s.endpoint)).toEqual([
      'https://web.push.apple.com/BUSY-SECRET-PATH',
      'https://updates.push.services.mozilla.com/ok',
    ]);
    expect(cap.lines().filter((l) => l.msg === 'push not delivered')).toMatchObject([
      { host: 'fcm.googleapis.com', status: 410 },
      { host: 'web.push.apple.com', status: 500 },
    ]);
    expect(cap.text()).not.toContain('SECRET-PATH');
    expect(cap.text()).not.toContain('Sara');
  });

  it('never sends to a stored endpoint that is not a push service, and removes it', async () => {
    const deps = setup();
    device(deps.db, { role: 'admin' }, 'https://169.254.169.254/latest');
    const t = recorder();
    expect(await createNotifier(deps, t).notify({ role: 'admin' }, MSG)).toBe(0);
    expect(t.sends).toEqual([]);
    expect(listPushSubscriptions(deps.db, { role: 'admin' })).toEqual([]);
  });

  it('never throws, cuts long bodies, and does nothing without devices', async () => {
    const deps = setup();
    const t = recorder();
    const notifier = createNotifier(deps, t);
    expect(await notifier.notify({ role: 'admin' }, MSG)).toBe(0);
    expect(t.sends).toEqual([]);
    device(deps.db, { role: 'admin' }, 'https://fcm.googleapis.com/fcm/send/a');
    await notifier.notify({ role: 'admin' }, { ...MSG, body: 'x'.repeat(500) });
    expect((JSON.parse(t.sends[0]!.payload) as { body: string }).body).toHaveLength(200);
    const broken = createNotifier(deps, async () => {
      throw new Error('socket hang up');
    });
    await expect(broken.notify({ role: 'admin' }, MSG)).resolves.toBe(0);
  });
});

describe('allowedEndpoint', () => {
  it('accepts only https URLs on known push services', () => {
    expect(allowedEndpoint('https://fcm.googleapis.com/fcm/send/x')).toBe(true);
    expect(allowedEndpoint('https://fcm.googleapis.com:443/fcm/send/x')).toBe(true);
    expect(allowedEndpoint('https://wns2-db5p.notify.windows.com/w/?token=x')).toBe(true);
    expect(allowedEndpoint('https://FCM.googleapis.com/x')).toBe(true);
    for (const bad of ['https://fcm.googleapis.com.evil.test/x', 'https://evil.test/#@fcm.googleapis.com', 'https://.notify.windows.com/x', 'ftp://fcm.googleapis.com/x']) {
      expect(allowedEndpoint(bad), bad).toBe(false);
    }
  });
});

describe('push subscriptions', () => {
  it('stamps created_at from the practice clock, not from the database default', () => {
    const restore = freezeClock('2026-11-10T14:00:00.000Z');
    try {
      const deps = setup();
      setDemoOffsetMs(3 * 86_400_000);
      device(deps.db, { role: 'admin' }, 'https://push.example.test/a');
      expect(deps.db.prepare('SELECT created_at FROM push_subscriptions').pluck().get()).toBe('2026-11-13T14:00:00.000Z');
    } finally {
      restore();
    }
  });
});
