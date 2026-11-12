import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WaInbound, WaOwner } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { makeDeps, testEnv, tmpDb, type TmpDb } from '../../test/helpers.js';
import { fakeSocketFactory, writePairedCreds, type FakeSocketFactory } from './fake-socket.js';
import { createWaSessions, type SessionManager } from './sessions.js';

const NUMBER = '+971500000002';

interface Ctx {
  tmp: TmpDb;
  deps: AppDeps;
  fake: FakeSocketFactory;
  business: WaInbound[];
  sessions: SessionManager;
  authDir: (owner: string) => string;
}

function setup(over: Partial<AppDeps> = {}, factory = fakeSocketFactory()): Ctx {
  const tmp = tmpDb();
  const { deps } = makeDeps({ env: testEnv({ DATA_DIR: tmp.dir }), ...over }, tmp);
  const business: WaInbound[] = [];
  const sessions = createWaSessions(deps, {
    socketFactory: factory.factory,
    onBusinessMessage: async (m) => void business.push(m),
  });
  return { tmp, deps, fake: factory, business, sessions, authDir: (o) => join(tmp.dir, 'wa-auth', o) };
}

const row = (c: Ctx, owner: string): { status: string; linked_number: string | null } | undefined =>
  c.tmp.db.prepare('SELECT status, linked_number FROM wa_sessions WHERE owner = ?').get(owner) as never;

const msg = (o: Partial<WaInbound> = {}): WaInbound => ({
  owner: 'business',
  wa_message_id: 'X1',
  chat_kind: 'user',
  remote_phone: '+971551234567',
  from_me: false,
  text: 'hi',
  media_kind: null,
  timestamp: new Date().toISOString(),
  ...o,
});

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

let c: Ctx;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  await c.sessions.stopAll();
  c.tmp.cleanup();
  vi.useRealTimers();
});

describe('linking', () => {
  it('link starts a socket in waiting_qr; QR rotations render to a data URL; open marks it linked', async () => {
    c = setup();
    const v = await c.sessions.link('business');
    expect(v).toMatchObject({ owner: 'business', status: 'waiting_qr', qr_data_url: null, linked_number: null });
    expect(row(c, 'business')?.status).toBe('waiting_qr');

    c.fake.last('business').emit({ type: 'qr', qr: 'first-qr-payload' });
    await vi.waitFor(() => expect(c.sessions.qr('business')).toMatch(/^data:image\/png;base64,/), { timeout: 5_000 });
    const first = c.sessions.qr('business');
    c.fake.last('business').emit({ type: 'qr', qr: 'second-qr-payload' });
    await vi.waitFor(() => expect(c.sessions.qr('business')).not.toBe(first), { timeout: 5_000 });
    expect(c.sessions.status('business').status).toBe('waiting_qr');

    c.fake.last('business').emit({ type: 'open', number: NUMBER });
    expect(c.sessions.status('business')).toEqual({ owner: 'business', status: 'linked', qr_data_url: null, linked_number: NUMBER });
    expect(c.sessions.qr('business')).toBeNull();
    expect(row(c, 'business')).toEqual({ status: 'linked', linked_number: NUMBER });
    expect(c.sessions.businessSocket()).toBe(c.fake.last('business'));
  });

  it('keeps one socket per owner when link is called again', async () => {
    c = setup();
    await c.sessions.link('business');
    await c.sessions.link('business');
    expect(c.fake.sockets.get('business')).toHaveLength(1);
    c.fake.last('business').emit({ type: 'open', number: NUMBER });
    await c.sessions.link('business');
    expect(c.fake.sockets.get('business')).toHaveLength(1);
  });

  it('uses the business auth dir and a socket that can send', async () => {
    c = setup();
    await c.sessions.link('business');
    expect(c.fake.last('business').args).toMatchObject({ authDir: c.authDir('business'), readOnly: false });
  });

  it.each(['agent:7', 'agent:0', 'agent:-1', 'agent:1/../x', '../etc', 'agent:', 'agent:7x', '', 'Business'])('refuses owner %j and touches no directory', async (owner) => {
    c = setup();
    await expect(c.sessions.link(owner as WaOwner)).rejects.toThrow('invalid_owner');
    await expect(c.sessions.unlink(owner as WaOwner)).rejects.toThrow('invalid_owner');
    expect(c.fake.sockets.size).toBe(0);
    expect(existsSync(join(c.tmp.dir, 'wa-auth'))).toBe(false);
  });

  it('a socket that fails to start leaves the owner unlinked and reports the error', async () => {
    let fail = true;
    c = setup({}, fakeSocketFactory({ failWith: () => (fail ? new Error('boom') : null) }));
    await expect(c.sessions.link('business')).rejects.toThrow('boom');
    expect(c.sessions.status('business').status).toBe('unlinked');
    fail = false;
    await expect(c.sessions.link('business')).resolves.toMatchObject({ status: 'waiting_qr' });
  });
});

describe('unlinking', () => {
  it('logs out, deletes the auth dir, and ignores later events of the old socket', async () => {
    c = setup();
    await c.sessions.link('business');
    const s = c.fake.last('business');
    s.emit({ type: 'open', number: NUMBER });
    expect(existsSync(c.authDir('business'))).toBe(true);
    const v = await c.sessions.unlink('business');
    expect(v).toEqual({ owner: 'business', status: 'unlinked', qr_data_url: null, linked_number: null });
    expect(s.loggedOut).toBe(true);
    expect(s.closed).toBe(true);
    expect(existsSync(c.authDir('business'))).toBe(false);
    expect(row(c, 'business')).toEqual({ status: 'unlinked', linked_number: null });
    s.emit({ type: 'close', reason: 'logged_out' });
    s.emit({ type: 'open', number: NUMBER });
    expect(c.sessions.status('business').status).toBe('unlinked');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.fake.sockets.get('business')).toHaveLength(1);
  });

  it('still unlinks when WhatsApp cannot be told (socket offline)', async () => {
    c = setup();
    await c.sessions.link('business');
    c.fake.last('business').failLogout = true;
    await expect(c.sessions.unlink('business')).resolves.toMatchObject({ status: 'unlinked' });
    expect(existsSync(c.authDir('business'))).toBe(false);
  });

  it('unlink is a no-op for an owner that was never linked', async () => {
    c = setup();
    await expect(c.sessions.unlink('business')).resolves.toMatchObject({ status: 'unlinked' });
  });
});

describe('disconnects', () => {
  it('WhatsApp logging the session out marks logged_out, deletes creds and does not reconnect; Relink works', async () => {
    c = setup();
    await c.sessions.link('business');
    c.fake.last('business').emit({ type: 'open', number: NUMBER });
    c.fake.last('business').emit({ type: 'close', reason: 'logged_out' });
    expect(c.sessions.status('business')).toEqual({ owner: 'business', status: 'logged_out', qr_data_url: null, linked_number: null });
    expect(row(c, 'business')?.status).toBe('logged_out');
    expect(existsSync(c.authDir('business'))).toBe(false);
    expect(c.sessions.businessSocket()).toBeNull();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(c.fake.sockets.get('business')).toHaveLength(1);

    await expect(c.sessions.link('business')).resolves.toMatchObject({ status: 'waiting_qr' });
    expect(c.fake.sockets.get('business')).toHaveLength(2);
  });

  it('other disconnects reconnect with growing backoff, and a successful open resets it', async () => {
    c = setup();
    await c.sessions.link('business');
    c.fake.last('business').emit({ type: 'open', number: NUMBER });

    c.fake.last('business').emit({ type: 'close', reason: 'other' });
    expect(c.sessions.status('business').status).toBe('linked');
    expect(c.sessions.businessSocket()).toBeNull();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(c.fake.sockets.get('business')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.fake.sockets.get('business')).toHaveLength(2);

    c.fake.last('business').emit({ type: 'close', reason: 'other' }); // never opened: 2nd attempt waits 4 s
    await vi.advanceTimersByTimeAsync(3_999);
    expect(c.fake.sockets.get('business')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(c.fake.sockets.get('business')).toHaveLength(3);

    c.fake.last('business').emit({ type: 'open', number: NUMBER });
    c.fake.last('business').emit({ type: 'close', reason: 'other' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(c.fake.sockets.get('business')).toHaveLength(4);
  });

  it('caps the backoff', async () => {
    c = setup();
    await c.sessions.link('business');
    c.fake.last('business').emit({ type: 'open', number: NUMBER });
    for (let i = 0; i < 12; i += 1) {
      c.fake.last('business').emit({ type: 'close', reason: 'other' });
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(c.fake.sockets.get('business')).toHaveLength(13);
  });

  it('reopens at once after the restart WhatsApp requires following a QR scan', async () => {
    c = setup();
    await c.sessions.link('business');
    c.fake.last('business').emit({ type: 'close', reason: 'restart_required' });
    await flush();
    expect(c.fake.sockets.get('business')).toHaveLength(2);
    expect(c.sessions.status('business').status).toBe('waiting_qr');
    c.fake.last('business').emit({ type: 'open', number: NUMBER });
    expect(c.sessions.status('business').status).toBe('linked');
  });

  it('an unscanned QR that expires returns the owner to unlinked', async () => {
    c = setup();
    await c.sessions.link('business');
    c.fake.last('business').emit({ type: 'close', reason: 'other' });
    expect(c.sessions.status('business').status).toBe('unlinked');
    expect(existsSync(c.authDir('business'))).toBe(false);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(c.fake.sockets.get('business')).toHaveLength(1);
  });
});

describe('restoreAll', () => {
  it('reconnects the business session when it has paired auth, and leaves other directories alone', async () => {
    c = setup();
    mkdirSync(join(c.tmp.dir, 'wa-auth'), { recursive: true });
    writePairedCreds(c.authDir('business'));
    // Left behind by earlier versions that linked agent phones: never restored, never deleted.
    writePairedCreds(c.authDir('agent-3'));
    mkdirSync(c.authDir('not-an-owner'), { recursive: true });

    await c.sessions.restoreAll();
    expect([...c.fake.sockets.keys()]).toEqual(['business']);
    expect(existsSync(c.authDir('agent-3'))).toBe(true);
    expect(existsSync(c.authDir('not-an-owner'))).toBe(true);
    expect(c.sessions.status('business').status).toBe('linked');

    c.fake.last('business').emit({ type: 'open', number: NUMBER });
    expect(c.sessions.status('business').linked_number).toBe(NUMBER);
    expect(c.sessions.businessSocket()).not.toBeNull();
  });

  it('drops a business directory whose QR was never scanned', async () => {
    c = setup();
    mkdirSync(c.authDir('business'), { recursive: true });
    await c.sessions.restoreAll();
    expect(c.fake.sockets.size).toBe(0);
    expect(existsSync(c.authDir('business'))).toBe(false);
  });

  it('does nothing when no auth directory exists', async () => {
    c = setup();
    await c.sessions.restoreAll();
    expect(c.fake.sockets.size).toBe(0);
  });
  it('a restored owner whose reconnect keeps failing retries with backoff', async () => {
    let fail = true;
    c = setup({}, fakeSocketFactory({ failWith: () => (fail ? new Error('offline') : null) }));
    writePairedCreds(c.authDir('business'));
    await c.sessions.restoreAll();
    expect(c.fake.sockets.size).toBe(0);
    fail = false;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(c.fake.sockets.get('business')).toHaveLength(1);
  });
});

describe('message routing', () => {
  it('business messages go to the inbound pipeline, with the owner set by the session', async () => {
    c = setup();
    await c.sessions.link('business');
    c.fake.last('business').emit({ type: 'message', msg: msg() });
    expect(c.business).toHaveLength(1);
    expect(c.business[0]!.owner).toBe('business');
  });

  it('a message from a stopped session is dropped', async () => {
    c = setup();
    await c.sessions.link('business');
    const s = c.fake.last('business');
    await c.sessions.stopAll();
    s.emit({ type: 'message', msg: msg() });
    expect(c.business).toEqual([]);
    expect(s.closed).toBe(true);
  });
});
