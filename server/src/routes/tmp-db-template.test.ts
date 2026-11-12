import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { repointMockConnectors, seedAgent, testEnv, tmpDb, tmpDbFrom, type TmpDb } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { listIntegrations, readSecret } from '../integrations/store.js';

const opened: TmpDb[] = [];
const track = (t: TmpDb): TmpDb => (opened.push(t), t);
afterEach(() => {
  for (const t of opened.splice(0)) t.cleanup();
});

const names = (t: TmpDb): string[] => (t.db.prepare('SELECT first_name FROM agents ORDER BY id').pluck().all() as string[]);

describe('a test database built from a template', () => {
  it('starts with what the template holds, and two copies share no writes with it or each other', () => {
    const template = track(tmpDb());
    seedAgent(template.db, { first_name: 'Templa' });

    const a = track(tmpDbFrom(template));
    const b = track(tmpDbFrom(template));
    expect(names(a)).toEqual(['Templa']);
    expect(a.dir).not.toBe(b.dir);

    seedAgent(a.db, { first_name: 'OnlyA' });
    expect(names(a)).toEqual(['Templa', 'OnlyA']);
    expect(names(b)).toEqual(['Templa']);
    expect(names(template)).toEqual(['Templa']);

    // The template changing later does not reach a copy already made.
    seedAgent(template.db, { first_name: 'Later' });
    expect(names(b)).toEqual(['Templa']);
    expect(names(track(tmpDbFrom(template))).includes('Later')).toBe(true);
  });

  it('cleanup of a copy removes its folder and leaves the template usable', () => {
    const template = track(tmpDb());
    const copy = tmpDbFrom(template);
    expect(existsSync(copy.file)).toBe(true);
    copy.cleanup();
    expect(existsSync(copy.dir)).toBe(false);
    seedAgent(template.db, { first_name: 'Still' });
    expect(names(template)).toEqual(['Still']);
  });
});

describe('repointing the seeded mock connectors', () => {
  it('moves a copy to another mock without touching the template', () => {
    const first = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:41001', MOCK_DENTRIX_TOKEN: 'first-token' });
    const second = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:41002', MOCK_DENTRIX_TOKEN: 'second-token' });
    const key = parseSettingsKey(first.SETTINGS_KEY);
    const template = track(tmpDb());
    expect(seedConnectorsFromEnv(template.db, first, key).created).toEqual(['pms']);

    const copy = track(tmpDbFrom(template));
    repointMockConnectors(copy.db, second);

    const [row] = listIntegrations(copy.db);
    expect(row?.config).toEqual({ url: 'http://127.0.0.1:41002/mcp/dentrix' });
    expect(readSecret(copy.db, key, row!.id, 'auth_header')).toBe('Bearer second-token');
    expect(row?.enabled).toBe(true);

    const [orig] = listIntegrations(template.db);
    expect(orig?.config).toEqual({ url: 'http://127.0.0.1:41001/mcp/dentrix' });
    expect(readSecret(template.db, key, orig!.id, 'auth_header')).toBe('Bearer first-token');
  });

  it('leaves a role the env names no token for, and a database without the role, alone', () => {
    const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: 'http://127.0.0.1:41003', MOCK_DENTRIX_TOKEN: 'tok' });
    const empty = track(tmpDb());
    expect(() => repointMockConnectors(empty.db, env)).not.toThrow();
    expect(listIntegrations(empty.db)).toEqual([]);
  });
});
