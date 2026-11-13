// The one boot case (plan FD-62, PM consult 33; FD-48's review F6). No other test boots server/src/main.ts: the e2e
// stack only mirrors it, so a line dropped from main.ts would pass every case. This spawns the built server over a data
// folder whose last night was left `running`, and reads the row back once the process has listened and stopped.
// The checks build first (`pnpm -r build`), so server/dist/main.js is the build of this tree.

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { NightView } from '../../server/src/contracts.js';
import { openDb } from '../../server/src/db/index.js';
import { readNight } from '../../server/src/demo/night.js';
import { testEnv } from '../../server/test/helpers.js';

const MAIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'server', 'dist', 'main.js');
/** How long the process may take to listen, and to exit after SIGTERM, before the case fails naming which. */
const WAIT_MS = 10_000;

let child: ChildProcess | undefined;
let dataDir: string | undefined;

afterAll(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>((resolve) => child?.once('exit', () => resolve()));
    child.kill('SIGKILL');
    await exited;
  }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** testEnv's values as a process environment: lists comma-joined, unset values left out. */
function asProcessEnv(env: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v === null) continue;
    out[k] = Array.isArray(v) ? v.join(',') : String(v);
  }
  return out;
}

/** Resolves once `ok` holds for the text the stream has written, or rejects after WAIT_MS naming `what`. */
function waitForOutput(proc: ChildProcess, what: string, ok: (text: string) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error(`gave up waiting for ${what}`)), WAIT_MS);
    const done = (err?: Error): void => {
      clearTimeout(timer);
      proc.stdout?.off('data', onData);
      proc.off('exit', onExit);
      if (err) reject(err);
      else resolve();
    };
    const onData = (chunk: Buffer): void => {
      text += chunk.toString('utf8');
      if (ok(text)) done();
    };
    const onExit = (code: number | null): void => done(new Error(`the server exited (${code}) before ${what}`));
    proc.stdout?.on('data', onData);
    proc.once('exit', onExit);
  });
}

describe('boot', () => {
  it('a night left running is interrupted at boot', async () => {
    expect(existsSync(MAIN), 'server/dist/main.js is built').toBe(true);
    dataDir = mkdtempSync(join(tmpdir(), 'boot-case-'));
    const file = join(dataDir, 'lead-desk.sqlite');

    // Before the spawn: the database opened once, as main.ts opens it, holding FD-48's `demo_night` row of a night that
    // was still playing when its process ended.
    const running: NightView = {
      id: 'night_bootcase',
      state: 'running',
      from: '2026-11-10T23:30:00.000Z',
      to: '2026-11-11T14:00:00.000Z',
      at: '2026-11-11T02:00:00.000Z',
      started_at: '2026-11-10T22:00:00.000Z',
      finished_at: null,
      error: null,
      counts: { sent: 3, reply: 1, booked: 0, handoff: 0, opt_out: 0, job: 1 },
      pips: [{ at: '2026-11-10T23:30:00.000Z', kind: 'sent', n: 3 }],
    };
    const before = openDb(file);
    before.prepare("INSERT INTO settings (key, value) VALUES ('demo_night', ?)").run(JSON.stringify(running));
    // FD-48's own reader takes the row as a running night: the shape is the one markInterrupted reads.
    expect(readNight(before)).toEqual(running);
    before.close();

    // The built server, with the smoke tests' env, that data folder and a free loopback port. NODE_ENV is development
    // because createLogger is silent under test, and the case waits for the listen line.
    const port = await freePort();
    const env = asProcessEnv({ ...testEnv({ DATA_DIR: dataDir, PORT: port, HOST: '127.0.0.1', NODE_ENV: 'development' }) });
    const proc = spawn(process.execPath, [MAIN], { env: { ...env, PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child = proc;
    await waitForOutput(proc, 'the listen line', (text) => text.includes(`127.0.0.1:${port}`) && /listening/i.test(text));

    const exited = new Promise<number | null>((resolve) => proc.once('exit', (code) => resolve(code)));
    proc.kill('SIGTERM');
    const stopped = await Promise.race([exited, new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), WAIT_MS))]);
    expect(stopped, 'the server exits on SIGTERM').toBe(0);

    // The row as the boot left it: interrupted, with its finish time, and the rest of the night as it was.
    const after = openDb(file);
    try {
      const night = readNight(after);
      expect(night?.state).toBe('interrupted');
      expect(night?.finished_at).not.toBeNull();
      expect(night).toMatchObject({ ...running, state: 'interrupted', finished_at: expect.any(String) });
    } finally {
      after.close();
    }
  });
});
