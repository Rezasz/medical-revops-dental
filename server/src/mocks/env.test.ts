import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadMocksEnvOrExit, parseMocksEnv } from './env.js';

const ADMIN = 'a'.repeat(32);
const base = { MOCKS_DATA_DIR: '/tmp/mocks-data', MOCKS_ADMIN_TOKEN: ADMIN };

afterEach(() => vi.restoreAllMocks());

describe('mocks env', () => {
  it('requires the data dir and a 32-character admin token; defaults the rest', () => {
    const empty = parseMocksEnv({});
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.problems).toContain('MOCKS_DATA_DIR is missing');
      expect(empty.problems).toContain('MOCKS_ADMIN_TOKEN is missing');
    }

    // 31 characters is one short; the problem names the variable and never echoes the value.
    const short = parseMocksEnv({ ...base, MOCKS_ADMIN_TOKEN: 'b'.repeat(31) });
    expect(short.ok).toBe(false);
    if (!short.ok) {
      expect(short.problems).toEqual(['MOCKS_ADMIN_TOKEN must be at least 32 characters']);
      expect(JSON.stringify(short.problems)).not.toContain('b'.repeat(31));
    }

    const ok = parseMocksEnv(base);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.env).toEqual({
      MOCKS_PORT: 4100,
      MOCKS_HOST: '0.0.0.0',
      MOCKS_DATA_DIR: '/tmp/mocks-data',
      MOCKS_ADMIN_TOKEN: ADMIN,
      MOCKS_SEED: 20261110,
      MOCKS_TIME_ZONE: 'America/Phoenix',
      MOCKS_PUBLIC_URL: 'http://localhost:4100',
    });
  });

  it('reads the given values, and the public URL follows the port when it is not set', () => {
    const r = parseMocksEnv({
      ...base,
      MOCKS_PORT: '4200',
      MOCKS_SEED: '7',
      MOCKS_TIME_ZONE: 'America/Denver',
      MOCKS_PUBLIC_URL: 'http://mocks:4200',
    });
    expect(r).toMatchObject({
      ok: true,
      env: { MOCKS_PORT: 4200, MOCKS_SEED: 7, MOCKS_TIME_ZONE: 'America/Denver', MOCKS_PUBLIC_URL: 'http://mocks:4200' },
    });
    const derived = parseMocksEnv({ ...base, MOCKS_PORT: '4300' });
    expect(derived).toMatchObject({ ok: true, env: { MOCKS_PUBLIC_URL: 'http://localhost:4300' } });
  });

  it('treats a blank optional variable as unset (the .env.example ships them blank)', () => {
    const r = parseMocksEnv({ ...base, MOCKS_PORT: '', MOCKS_SEED: '', MOCKS_TIME_ZONE: '', MOCKS_PUBLIC_URL: '' });
    expect(r).toMatchObject({ ok: true, env: { MOCKS_PORT: 4100, MOCKS_SEED: 20261110, MOCKS_TIME_ZONE: 'America/Phoenix' } });
  });

  it('MOCKS_HOST defaults to 0.0.0.0 and takes an address', () => {
    for (const unset of [undefined, '', '  ']) {
      const r = parseMocksEnv({ ...base, MOCKS_HOST: unset });
      expect(r.ok ? r.env.MOCKS_HOST : r.problems.join('; '), `MOCKS_HOST=${JSON.stringify(unset)}`).toBe('0.0.0.0');
    }
    for (const address of ['127.0.0.1', '::1']) {
      const r = parseMocksEnv({ ...base, MOCKS_HOST: address });
      expect(r.ok ? r.env.MOCKS_HOST : r.problems.join('; '), address).toBe(address);
    }
    for (const refused of ['localhost', 'not an address']) {
      const r = parseMocksEnv({ ...base, MOCKS_HOST: refused });
      expect(r.ok, refused).toBe(false);
      if (r.ok) continue;
      expect(r.problems, refused).toEqual(['MOCKS_HOST must be an IPv4 or IPv6 address']);
      expect(r.problems.join(' '), refused).not.toContain(refused);
    }
  });

  it('rejects a bad port, seed, time zone or URL, naming the variable', () => {
    for (const [key, value] of [
      ['MOCKS_PORT', 'eighty'],
      ['MOCKS_PORT', '70000'],
      ['MOCKS_SEED', '1.5'],
      ['MOCKS_SEED', 'abc'],
      ['MOCKS_TIME_ZONE', 'Mars/Olympus'],
      ['MOCKS_PUBLIC_URL', 'not a url'],
    ] as const) {
      const r = parseMocksEnv({ ...base, [key]: value });
      expect(r.ok, `${key}=${value}`).toBe(false);
      if (!r.ok) expect(r.problems[0], `${key}=${value}`).toMatch(new RegExp(`^${key} `));
    }
  });

  it('loadMocksEnvOrExit exits naming the variables, never the values', () => {
    vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('exit');
    }) as never);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => loadMocksEnvOrExit({ MOCKS_ADMIN_TOKEN: 'short-secret-value' })).toThrow('exit');
    expect(process.exit).toHaveBeenCalledWith(1);
    const printed = String(err.mock.calls[0]?.[0]);
    expect(printed).toContain('MOCKS_DATA_DIR');
    expect(printed).toContain('MOCKS_ADMIN_TOKEN');
    expect(printed).not.toContain('short-secret-value');
  });

  it('loadMocksEnvOrExit returns the env when it is valid', () => {
    expect(loadMocksEnvOrExit(base).MOCKS_PORT).toBe(4100);
  });
});
