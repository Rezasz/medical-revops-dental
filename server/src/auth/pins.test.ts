import bcrypt from 'bcryptjs';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogger, makeDeps, seedAgent, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { getAgentRow } from '../db/agents.js';
import {
  PIN_BCRYPT_ROUNDS,
  PIN_LOCK_MS,
  createAgentPins,
  generatePin,
  verifyAgentPin,
} from './pins.js';

// Wraps the real bcrypt.compare so tests can see whether a hash comparison ran.
vi.mock('bcryptjs', async (importOriginal) => {
  const real = (await importOriginal()) as typeof import('bcryptjs');
  const compare = vi.fn(real.default.compare);
  return { ...real, compare, default: { ...real.default, compare } };
});
const compareSpy = vi.mocked(bcrypt.compare);

let deps: TestDeps;
let tmp: TmpDb;
beforeEach(() => {
  ({ deps, tmp } = makeDeps());
  compareSpy.mockClear();
});
afterEach(() => tmp.cleanup());

// Low-cost hashes keep the seeds fast; verification reads the cost from the hash itself.
const hash = (pin: string) => bcrypt.hashSync(pin, 4);
const row = (id: number) => getAgentRow(deps.db, id)!;
const lockouts = (id: number) => JSON.parse(row(id).pin_lockouts_24h) as string[];
let sessionSeq = 0;
const insertSession = (agentId: number | null) => {
  const id = `session-${++sessionSeq}`;
  deps.db
    .prepare('INSERT INTO sessions (id, role, agent_id, expires_at) VALUES (?, ?, ?, ?)')
    .run(id, agentId === null ? 'admin' : 'agent', agentId, new Date(Date.now() + 3_600_000).toISOString());
  return id;
};
const sessionIds = () => deps.db.prepare('SELECT id FROM sessions').pluck().all() as string[];
/** Holds the next bcrypt.compare until release(); it then answers with the real comparison. */
function holdNextCompare() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const real = compareSpy.getMockImplementation()!;
  compareSpy.mockImplementationOnce((async (pin: string, h: string) => {
    await gate;
    return real(pin, h);
  }) as typeof real);
  return () => release();
}
const T0 = new Date('2026-10-24T08:00:00.000Z');
const at = (ms: number) => () => new Date(T0.getTime() + ms);
const MIN = 60_000;

describe('generatePin', () => {
  it('zero-pads to four digits', () => {
    expect(generatePin(() => 0)).toBe('0000');
    expect(generatePin(() => 7)).toBe('0007');
    expect(generatePin(() => 42)).toBe('0042');
    expect(generatePin(() => 9999)).toBe('9999');
  });

  it('draws from the whole 0000–9999 range', () => {
    const pins = Array.from({ length: 3000 }, () => generatePin());
    for (const p of pins) expect(p).toMatch(/^\d{4}$/);
    const values = pins.map(Number);
    // With randomInt(0, 10000) each check below fails with probability ~0.9^3000.
    expect(values.some((v) => v < 1000)).toBe(true);
    expect(values.some((v) => v >= 9000)).toBe(true);
    expect(new Set(pins).size).toBeGreaterThan(2000);
  });
});

describe('issuePin', () => {
  const sentPin = () => {
    const last = deps.waSender.sent.at(-1)!;
    const m = /^Your Medical RevOps PIN is (\d{4})\. Log in at (.+)$/.exec(last.text);
    expect(m, last.text).not.toBeNull();
    expect(m![2]).toBe(deps.env.PUBLIC_URL);
    return m![1]!;
  };

  it('sends the PIN to the agent from the business number and stores only a bcrypt hash', async () => {
    const agent = seedAgent(deps.db);
    const res = await createAgentPins(deps).issuePin(agent.id);
    expect(res).toEqual({ ok: true });
    expect(deps.waSender.sent).toHaveLength(1);
    expect(deps.waSender.sent[0]!.to).toBe(agent.whatsapp);
    const pin = sentPin();
    const r = row(agent.id);
    expect(r.pin_hash).not.toBeNull();
    expect(r.pin_hash).not.toContain(pin);
    expect(bcrypt.getRounds(r.pin_hash!)).toBe(PIN_BCRYPT_ROUNDS);
    expect(await bcrypt.compare(pin, r.pin_hash!)).toBe(true);
    // Nothing else in the agents row or the conversation messages hold the PIN.
    expect(Object.values(r).filter((v) => v === pin)).toEqual([]);
    expect(deps.db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get()).toBe(0);
    expect(JSON.stringify(res)).not.toContain(pin);
  });

  it('never sends a PIN to a demo agent, whatever its fields say (LD-28)', async () => {
    const agent = seedAgent(deps.db, { demo: true, active: true });
    expect(await createAgentPins(deps).issuePin(agent.id)).toEqual({ ok: false, error: 'agent_demo' });
    expect(deps.waSender.sent).toEqual([]);
    expect(row(agent.id).pin_hash).toBeNull();
  });

  it('never logs the PIN or the message text', async () => {
    const cap = captureLogger();
    deps.log = cap.log;
    const agent = seedAgent(deps.db);
    await createAgentPins(deps).issuePin(agent.id);
    const pin = sentPin();
    expect(cap.lines().length).toBeGreaterThan(0);
    expect(cap.text()).not.toContain('Your Medical RevOps PIN');
    // pid/time/hostname are pino's own fields and could hold the same four digits by chance.
    const fields = cap.lines().map(({ pid: _p, time: _t, hostname: _h, ...rest }) => rest);
    expect(JSON.stringify(fields)).not.toMatch(new RegExp(`\\b${pin}\\b`));
  });

  it('resets the fail count, the lock and the 24 h lockouts, and voids the old PIN', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1111') });
    deps.db
      .prepare('UPDATE agents SET pin_failed_count = 3, pin_locked_until = ?, pin_lockouts_24h = ? WHERE id = ?')
      .run(new Date(Date.now() + PIN_LOCK_MS).toISOString(), JSON.stringify([new Date().toISOString()]), agent.id);
    expect(await createAgentPins(deps).issuePin(agent.id)).toEqual({ ok: true });
    const r = row(agent.id);
    expect(r.pin_failed_count).toBe(0);
    expect(r.pin_locked_until).toBeNull();
    expect(r.pin_lockouts_24h).toBe('[]');
    const pin = sentPin();
    if (pin !== '1111') expect(await verifyAgentPin(deps.db, agent.whatsapp, '1111')).toEqual({ ok: false, reason: 'invalid' });
    expect(await verifyAgentPin(deps.db, agent.whatsapp, pin)).toEqual({ ok: true, agent_id: agent.id });
  });

  it('a voided PIN works again only after a new one is issued', async () => {
    const agent = seedAgent(deps.db, { pin_hash: null });
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '0000')).toEqual({ ok: false, reason: 'invalid' });
    await createAgentPins(deps).issuePin(agent.id);
    expect(await verifyAgentPin(deps.db, agent.whatsapp, sentPin())).toEqual({ ok: true, agent_id: agent.id });
  });

  it('refuses when the business WhatsApp is not linked, without sending or changing the PIN', async () => {
    const old = hash('1234');
    const agent = seedAgent(deps.db, { pin_hash: old });
    deps.waSender.linked = false;
    const res = await createAgentPins(deps).issuePin(agent.id);
    expect(res).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    expect(deps.waSender.sent).toEqual([]);
    expect(row(agent.id).pin_hash).toBe(old);
  });

  it('checks the link status before generating or sending anything', async () => {
    const old = hash('1234');
    const agent = seedAgent(deps.db, { pin_hash: old });
    // A sender that would still deliver: only the status check can stop the PIN going out.
    for (const status of ['unlinked', 'waiting_qr', 'logged_out'] as const) {
      deps.waSender.status = () => ({ owner: 'business', status, qr_data_url: null, linked_number: null });
      expect(await createAgentPins(deps).issuePin(agent.id), status).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    }
    expect(deps.waSender.sent).toEqual([]);
    expect(row(agent.id).pin_hash).toBe(old);
  });

  it("signs the agent out everywhere: a new PIN deletes all of that agent's sessions", async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1111') });
    const other = seedAgent(deps.db);
    const s1 = insertSession(agent.id);
    const s2 = insertSession(agent.id);
    const keepOther = insertSession(other.id);
    const keepAdmin = insertSession(null);
    expect(await createAgentPins(deps).issuePin(agent.id)).toEqual({ ok: true });
    const left = sessionIds();
    expect(left).not.toContain(s1);
    expect(left).not.toContain(s2);
    expect(left.sort()).toEqual([keepOther, keepAdmin].sort());
  });

  it('keeps the sessions when issuePin fails', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1111') });
    const s = insertSession(agent.id);
    deps.waSender.linked = false;
    expect(await createAgentPins(deps).issuePin(agent.id)).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    expect(sessionIds()).toEqual([s]);
    deps.waSender.linked = true;
    deps.waSender.sendToNumber = async () => ({ ok: false, error: 'send_failed' });
    expect(await createAgentPins(deps).issuePin(agent.id)).toEqual({ ok: false, error: 'send_failed' });
    expect(sessionIds()).toEqual([s]);
  });

  it('keeps the old PIN when the send fails', async () => {
    const old = hash('1234');
    const agent = seedAgent(deps.db, { pin_hash: old });
    deps.db.prepare('UPDATE agents SET pin_failed_count = 2 WHERE id = ?').run(agent.id);
    deps.waSender.sendToNumber = async () => ({ ok: false, error: 'send_failed' });
    const res = await createAgentPins(deps).issuePin(agent.id);
    expect(res).toEqual({ ok: false, error: 'send_failed' });
    expect(row(agent.id).pin_hash).toBe(old);
    expect(row(agent.id).pin_failed_count).toBe(2);
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '1234')).toEqual({ ok: true, agent_id: agent.id });
  });

  it('reads the sender from deps at call time', async () => {
    const agent = seedAgent(deps.db);
    const pins = createAgentPins(deps);
    const calls: string[] = [];
    deps.waSender = { ...deps.waSender, sendToNumber: async (to) => (calls.push(to), { ok: true, wa_message_id: 'X' }) };
    expect(await pins.issuePin(agent.id)).toEqual({ ok: true });
    expect(calls).toEqual([agent.whatsapp]);
  });

  it('answers agent_not_found for an unknown agent', async () => {
    expect(await createAgentPins(deps).issuePin(99_999)).toEqual({ ok: false, error: 'agent_not_found' });
    expect(deps.waSender.sent).toEqual([]);
  });
});

describe('verifyAgentPin', () => {
  it('accepts the right PIN for the number in any common format', async () => {
    const agent = seedAgent(deps.db, { whatsapp: '+16025550142', pin_hash: hash('0042') });
    for (const input of ['+16025550142', '(602) 555-0142', '001 602 555 0142', '16025550142', '6025550142']) {
      expect(await verifyAgentPin(deps.db, input, '0042'), input).toEqual({ ok: true, agent_id: agent.id });
    }
  });

  it('gives the same answer, after a bcrypt comparison, for a wrong PIN, an unknown number, a voided PIN and an inactive agent', async () => {
    const good = seedAgent(deps.db, { pin_hash: hash('1234') });
    const voided = seedAgent(deps.db, { pin_hash: null });
    const inactive = seedAgent(deps.db, { pin_hash: hash('1234'), active: false });
    const cases: [string, string][] = [
      [good.whatsapp, '9999'],
      ['+16025559999', '1234'],
      ['not a number', '1234'],
      [voided.whatsapp, '1234'],
      [inactive.whatsapp, '1234'],
    ];
    for (const [phone, pin] of cases) {
      compareSpy.mockClear();
      expect(await verifyAgentPin(deps.db, phone, pin), phone).toEqual({ ok: false, reason: 'invalid' });
      expect(compareSpy, phone).toHaveBeenCalledTimes(1);
    }
    // Only the real agent's wrong PIN counts toward a lock.
    expect(row(good.id).pin_failed_count).toBe(1);
    expect(row(voided.id).pin_failed_count).toBe(0);
    expect(row(inactive.id).pin_failed_count).toBe(0);
  });

  it('resets the fail count after a right PIN', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    for (let i = 0; i < 4; i++) await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(0));
    expect(row(agent.id).pin_failed_count).toBe(4);
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '1234', at(0))).toEqual({ ok: true, agent_id: agent.id });
    expect(row(agent.id).pin_failed_count).toBe(0);
    expect(row(agent.id).pin_locked_until).toBeNull();
  });

  it('locks for 15 minutes on the 5th wrong PIN and refuses the 6th even with the right PIN, without checking it', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    for (let i = 1; i <= 4; i++) {
      expect(await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(i * 1000))).toEqual({ ok: false, reason: 'invalid' });
    }
    const until = new Date(T0.getTime() + 5000 + PIN_LOCK_MS).toISOString();
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(5000))).toEqual({ ok: false, reason: 'locked', until });
    expect(row(agent.id).pin_locked_until).toBe(until);
    expect(lockouts(agent.id)).toHaveLength(1);

    compareSpy.mockClear();
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '1234', at(6000))).toEqual({ ok: false, reason: 'locked', until });
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(5000 + PIN_LOCK_MS - 1))).toEqual({ ok: false, reason: 'locked', until });
    expect(compareSpy).not.toHaveBeenCalled();
    // Attempts during the lock do not count toward another lock.
    expect(lockouts(agent.id)).toHaveLength(1);
    expect(row(agent.id).pin_failed_count).toBe(0);
    expect(row(agent.id).pin_locked_until).toBe(until);
  });

  it('accepts the right PIN once the lock has expired, and gives five fresh attempts', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    for (let i = 0; i < 5; i++) await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(0));
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '1234', at(PIN_LOCK_MS))).toEqual({ ok: true, agent_id: agent.id });
    expect(row(agent.id).pin_locked_until).toBeNull();
    for (let i = 0; i < 4; i++) {
      expect(await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(PIN_LOCK_MS + MIN))).toEqual({ ok: false, reason: 'invalid' });
    }
    expect((await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(PIN_LOCK_MS + MIN))).ok).toBe(false);
    expect(row(agent.id).pin_locked_until).not.toBeNull();
  });

  it('voids the PIN on the 3rd lockout within 24 hours', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    const lockAt = async (ms: number) => {
      let last;
      for (let i = 0; i < 5; i++) last = await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(ms));
      return last;
    };
    expect((await lockAt(0))?.ok).toBe(false);
    expect(await lockAt(20 * MIN)).toMatchObject({ reason: 'locked' });
    expect(row(agent.id).pin_hash).not.toBeNull();
    expect(await lockAt(40 * MIN)).toEqual({ ok: false, reason: 'voided' });
    const r = row(agent.id);
    expect(r.pin_hash).toBeNull();
    expect(r.pin_locked_until).toBeNull();
    expect(lockouts(agent.id)).toHaveLength(3);
    // The right PIN no longer works, even long after.
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '1234', at(48 * 60 * MIN))).toEqual({ ok: false, reason: 'invalid' });
  });

  it('counts only lockouts from the last 24 hours', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    const lockAt = async (ms: number) => {
      let last;
      for (let i = 0; i < 5; i++) last = await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(ms));
      return last;
    };
    await lockAt(0);
    await lockAt(60 * MIN);
    // 24 h and 1 min after the first lockout: only the second one is still inside the window.
    expect(await lockAt(24 * 60 * MIN + MIN)).toMatchObject({ reason: 'locked' });
    expect(row(agent.id).pin_hash).not.toBeNull();
    expect(lockouts(agent.id)).toHaveLength(2);
  });

  it('checks at most five PINs per lock window when attempts run concurrently', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    const pins = ['0000', '0001', '0002', '0003', '0004', '0005', '1234', '0007', '0008', '0009'];
    const results = await Promise.all(pins.map((p) => verifyAgentPin(deps.db, agent.whatsapp, p, at(0))));
    expect(compareSpy).toHaveBeenCalledTimes(5);
    expect(results.filter((r) => r.ok)).toEqual([]);
    expect(results.filter((r) => !r.ok && r.reason === 'invalid')).toHaveLength(4);
    expect(lockouts(agent.id)).toHaveLength(1);
  });

  it('a wrong PIN counts on top of failures another connection is still writing', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    // Plain JavaScript on the server's own better-sqlite3: a second process on the same file. It takes the write lock,
    // raises the agent's failures to 4, tells the test, holds the lock for 200 ms and commits.
    const worker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       const Database = require(workerData.driver);
       const db = new Database(workerData.file);
       db.pragma('busy_timeout = 5000');
       db.exec('BEGIN IMMEDIATE');
       db.prepare('UPDATE agents SET pin_failed_count = 4 WHERE id = ?').run(workerData.id);
       parentPort.postMessage('holding');
       setTimeout(() => { db.exec('COMMIT'); db.close(); }, 200);`,
      { eval: true, workerData: { driver: createRequire(import.meta.url).resolve('better-sqlite3'), file: tmp.file, id: agent.id } },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        worker.once('message', () => resolve());
        worker.once('error', reject);
      });
      // The fifth failure in a row: it waits for the other write, counts on top of it, and locks.
      expect(await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(0))).toMatchObject({ ok: false, reason: 'locked' });
      expect(row(agent.id).pin_locked_until).toBe(new Date(T0.getTime() + PIN_LOCK_MS).toISOString());
      expect(row(agent.id).pin_failed_count).toBe(0);
    } finally {
      await worker.terminate();
    }
  });

  it('refuses a right PIN when another attempt locked the agent while it was being checked', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    for (let i = 0; i < 3; i++) await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(0));
    const release = holdNextCompare();
    // Attempt 4 (right PIN) is still in bcrypt when attempt 5 (wrong) locks the agent.
    const right = verifyAgentPin(deps.db, agent.whatsapp, '1234', at(1000));
    const until = new Date(T0.getTime() + 2000 + PIN_LOCK_MS).toISOString();
    expect(await verifyAgentPin(deps.db, agent.whatsapp, '0000', at(2000))).toEqual({ ok: false, reason: 'locked', until });
    release();
    expect(await right).toEqual({ ok: false, reason: 'locked', until });
    expect(row(agent.id).pin_locked_until).toBe(until);
  });

  it('refuses a right PIN when the agent was deactivated while it was being checked', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    const release = holdNextCompare();
    const pending = verifyAgentPin(deps.db, agent.whatsapp, '1234');
    deps.db.prepare('UPDATE agents SET active = 0 WHERE id = ?').run(agent.id);
    release();
    expect(await pending).toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects a right PIN whose hash was replaced while it was being checked', async () => {
    const agent = seedAgent(deps.db, { pin_hash: hash('1234') });
    const pending = verifyAgentPin(deps.db, agent.whatsapp, '1234');
    deps.db.prepare('UPDATE agents SET pin_hash = ? WHERE id = ?').run(hash('5678'), agent.id);
    expect(await pending).toEqual({ ok: false, reason: 'invalid' });
  });
});
