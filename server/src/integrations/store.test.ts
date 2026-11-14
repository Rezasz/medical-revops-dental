import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openDb } from '../db/index.js';
import { TEST_SETTINGS_KEY, tmpDb, type TmpDb } from '../../test/helpers.js';
import { parseSettingsKey } from './crypto.js';
import { PROVIDERS } from './providers.js';
import {
  clearSecret,
  createIntegration,
  getIntegration,
  integrationRevision,
  InvalidConfigError,
  listIntegrations,
  ProviderTakenError,
  readSecret,
  recordTest,
  RoleTakenError,
  setEnabled,
  setSecret,
  UnknownSecretError,
  updateIntegration,
} from './store.js';

// A stand-in value, not a credential.
const PLAIN = 'sk-test-PLAINTEXT-123456789';
const key = parseSettingsKey(TEST_SETTINGS_KEY);

let t: TmpDb;
beforeEach(() => {
  t = tmpDb();
  // A connector provider for these tests only; FD-12 adds the real ones.
  PROVIDERS.test_pms = {
    kind: 'connector',
    label: 'Test PMS',
    config: z.object({ base_url: z.string().min(1) }).strict(),
    secrets: ['token'],
    roles: ['pms', 'eligibility'],
  };
});
afterEach(() => {
  delete PROVIDERS.test_pms;
  t.cleanup();
});

function attempt(fn: () => unknown): { ok: true } | { ok: false; error: unknown } {
  try {
    fn();
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

const llm = (name = 'Main model') => createIntegration(t.db, { kind: 'llm', provider: 'openai', name, config: {} });
const pms = (name: string, role = 'pms') =>
  createIntegration(t.db, { kind: 'connector', provider: 'test_pms', role, name, config: { base_url: 'http://localhost:4100/mcp' } });
const secretRows = (id: number) =>
  t.db.prepare('SELECT COUNT(*) FROM integration_secrets WHERE integration_id = ?').pluck().get(id) as number;

describe('integrations store', () => {
  it('the plaintext secret is nowhere in the database file', () => {
    const view = llm();
    expect(view.secrets).toEqual([{ name: 'api_key', set: false, updated_at: null }]);
    setSecret(t.db, key, view.id, 'api_key', PLAIN);
    t.db.pragma('wal_checkpoint(TRUNCATE)');
    for (const file of [t.file, `${t.file}-wal`, `${t.file}-shm`]) {
      if (!existsSync(file)) continue;
      expect(readFileSync(file).includes(Buffer.from(PLAIN)), file).toBe(false);
    }
    // The main file holds the sealed row, so the check above read real data.
    const sealed = t.db.prepare('SELECT sealed FROM integration_secrets').pluck().get() as string;
    expect(readFileSync(t.file).includes(Buffer.from(sealed))).toBe(true);
    expect(readSecret(t.db, key, view.id, 'api_key')).toBe(PLAIN);
    expect(readSecret(t.db, key, view.id, 'other')).toBeNull();
    const after = getIntegration(t.db, view.id);
    expect(after?.secrets).toEqual([{ name: 'api_key', set: true, updated_at: expect.any(String) }]);
    expect(JSON.stringify(after)).not.toContain(PLAIN);
    expect(JSON.stringify(after)).not.toContain(sealed);
    // A sealed value copied onto another row does not open there.
    const other = llm('Second model');
    t.db.prepare('INSERT INTO integration_secrets (integration_id, name, sealed, updated_at) VALUES (?, ?, ?, ?)').run(other.id, 'api_key', sealed, 'x');
    expect(attempt(() => readSecret(t.db, key, other.id, 'api_key')).ok).toBe(false);
  });

  it("config is validated by the provider's schema", () => {
    const refusedConfig = (fn: () => unknown) => {
      const r = attempt(fn);
      return !r.ok && r.error instanceof InvalidConfigError;
    };
    const base = { kind: 'connector' as const, provider: 'test_pms', role: 'pms', name: 'Dentrix' };
    expect(refusedConfig(() => createIntegration(t.db, { ...base, config: {} }))).toBe(true);
    expect(refusedConfig(() => createIntegration(t.db, { ...base, config: { base_url: 7 } }))).toBe(true);
    // Unknown keys are refused, so a secret cannot be parked in the readable config.
    expect(refusedConfig(() => createIntegration(t.db, { ...base, config: { base_url: 'x', token: PLAIN } }))).toBe(true);
    expect(refusedConfig(() => createIntegration(t.db, { kind: 'llm', provider: 'openai', name: 'M', config: { api_key: PLAIN } }))).toBe(true);
    // The error names fields, never values.
    const r = attempt(() => createIntegration(t.db, { ...base, config: { base_url: 'x', token: PLAIN } }));
    if (!r.ok) expect(String((r.error as Error).message)).not.toContain(PLAIN);
    expect(listIntegrations(t.db)).toEqual([]);

    // An unknown provider, a kind that does not match it, and a role it does not hold are refused.
    expect(attempt(() => createIntegration(t.db, { kind: 'llm', provider: 'nope', name: 'X', config: {} })).ok).toBe(false);
    expect(attempt(() => createIntegration(t.db, { kind: 'connector', provider: 'openai', name: 'X', config: {} })).ok).toBe(false);
    expect(attempt(() => createIntegration(t.db, { ...base, role: 'billing', config: { base_url: 'x' } })).ok).toBe(false);
    expect(attempt(() => createIntegration(t.db, { kind: 'llm', provider: 'openai', role: 'pms', name: 'X', config: {} })).ok).toBe(false);
    expect(listIntegrations(t.db)).toEqual([]);

    const ok = createIntegration(t.db, { ...base, config: { base_url: 'http://localhost:4100/mcp' } });
    expect(ok).toMatchObject({ kind: 'connector', provider: 'test_pms', role: 'pms', name: 'Dentrix', enabled: false, status: 'untested' });
    expect(ok.config).toEqual({ base_url: 'http://localhost:4100/mcp' });
    expect(refusedConfig(() => updateIntegration(t.db, ok.id, { config: { base_url: '' } }))).toBe(true);
    expect(getIntegration(t.db, ok.id)?.config).toEqual({ base_url: 'http://localhost:4100/mcp' });
    expect(updateIntegration(t.db, ok.id, { config: { base_url: 'http://localhost:4100/v2' } }).config).toEqual({
      base_url: 'http://localhost:4100/v2',
    });
  });

  it('a secret name the provider does not take is refused', () => {
    const view = llm();
    const set = attempt(() => setSecret(t.db, key, view.id, 'password', PLAIN));
    expect(!set.ok && set.error instanceof UnknownSecretError).toBe(true);
    if (!set.ok) expect(String((set.error as Error).message)).not.toContain(PLAIN);
    expect(secretRows(view.id)).toBe(0);
    const cleared = attempt(() => clearSecret(t.db, view.id, 'password'));
    expect(!cleared.ok && cleared.error instanceof UnknownSecretError).toBe(true);
    // A name the provider takes works, and clearing it removes the row.
    setSecret(t.db, key, view.id, 'api_key', PLAIN);
    expect(secretRows(view.id)).toBe(1);
    clearSecret(t.db, view.id, 'api_key');
    expect(secretRows(view.id)).toBe(0);
    expect(getIntegration(t.db, view.id)?.secrets).toEqual([{ name: 'api_key', set: false, updated_at: null }]);
  });

  it('one enabled connector per role', () => {
    const a = pms('Dentrix A');
    const b = pms('Dentrix B');
    expect(setEnabled(t.db, a.id, true).enabled).toBe(true);
    const second = attempt(() => setEnabled(t.db, b.id, true));
    expect(!second.ok && second.error instanceof RoleTakenError).toBe(true);
    expect(getIntegration(t.db, b.id)?.enabled).toBe(false);

    // A second connection to the same file sees the same rule: it lives in the database, not in this process.
    const other = openDb(t.file);
    try {
      const raced = attempt(() => setEnabled(other, b.id, true));
      expect(!raced.ok && raced.error instanceof RoleTakenError).toBe(true);
    } finally {
      other.close();
    }

    // Another role is not limited. LLM rows hold no role; one enabled key per provider is their own rule (FD-83), and
    // its refusal says so.
    expect(setEnabled(t.db, pms('Eligibility', 'eligibility').id, true).enabled).toBe(true);
    expect(setEnabled(t.db, llm('M1').id, true).enabled).toBe(true);
    const sameProvider = attempt(() => setEnabled(t.db, llm('M2').id, true));
    expect(!sameProvider.ok && sameProvider.error instanceof ProviderTakenError).toBe(true);

    // Turning the first off frees the role.
    setEnabled(t.db, a.id, false);
    expect(setEnabled(t.db, b.id, true).enabled).toBe(true);
  });

  it('deleting an integration deletes its secrets', () => {
    const p = pms('Dentrix');
    setSecret(t.db, key, p.id, 'token', PLAIN);
    const keep = llm();
    setSecret(t.db, key, keep.id, 'api_key', PLAIN);
    expect(secretRows(p.id)).toBe(1);
    expect(attempt(() => t.db.prepare('DELETE FROM integrations WHERE id = ?').run(p.id)).ok).toBe(true);
    expect(secretRows(p.id)).toBe(0);
    expect(secretRows(keep.id)).toBe(1);
  });

  it('an integration id is never reused', () => {
    expect(llm('First').id).toBe(1);
    const second = llm('Second');
    expect(second.id).toBe(2);
    t.db.prepare('DELETE FROM integrations WHERE id = ?').run(second.id);
    // The id is part of every sealed value's aad and of the audit target, so it must never name a second integration.
    expect(llm('Third').id).toBe(3);
  });

  it('a secret or config change resets the test status; a rename keeps it', () => {
    const p = pms('Dentrix');
    const failed = () => recordTest(t.db, p.id, { ok: false, errorClass: 'AuthError', summary: '0 of 11 actions available' }, integrationRevision(t.db, p.id));
    const untested = (tested: string | null) => ({ status: 'untested', last_error_class: null, last_test_summary: null, last_tested_at: tested });

    const first = failed();
    expect(first).toMatchObject({ status: 'error', last_error_class: 'AuthError', last_test_summary: '0 of 11 actions available' });
    const tested = first.last_tested_at;
    expect(tested).not.toBeNull();

    // A name-only change keeps the status, and so does a config that does not change.
    expect(updateIntegration(t.db, p.id, { name: 'Dentrix main' })).toMatchObject({ status: 'error', last_error_class: 'AuthError' });
    expect(updateIntegration(t.db, p.id, { config: { base_url: 'http://localhost:4100/mcp' } })).toMatchObject({ status: 'error' });

    // Setting a secret.
    setSecret(t.db, key, p.id, 'token', PLAIN);
    expect(getIntegration(t.db, p.id)).toMatchObject(untested(tested));

    // Clearing a stored secret.
    const again = failed().last_tested_at;
    clearSecret(t.db, p.id, 'token');
    expect(getIntegration(t.db, p.id)).toMatchObject(untested(again));

    // Changing the config.
    const third = recordTest(t.db, p.id, { ok: true, summary: '11 of 11 actions available' }, integrationRevision(t.db, p.id)).last_tested_at;
    expect(getIntegration(t.db, p.id)?.status).toBe('ok');
    expect(updateIntegration(t.db, p.id, { config: { base_url: 'http://localhost:4100/v2' } })).toMatchObject(untested(third));
  });

  it('a result taken before a secret or config change is not recorded', () => {
    const p = pms('Dentrix');
    setSecret(t.db, key, p.id, 'token', PLAIN);
    const fresh = { status: 'untested', last_tested_at: null, last_error_class: null, last_test_summary: null };

    // A secret set while the test ran: the old revision no longer matches.
    const beforeSecret = integrationRevision(t.db, p.id);
    setSecret(t.db, key, p.id, 'token', `${PLAIN}-rotated`);
    expect(recordTest(t.db, p.id, { ok: true, summary: '11 of 11 actions available' }, beforeSecret)).toMatchObject(fresh);
    expect(getIntegration(t.db, p.id)).toMatchObject(fresh);

    // The same value set again still changes the revision: every seal draws a fresh IV.
    const beforeSame = integrationRevision(t.db, p.id);
    setSecret(t.db, key, p.id, 'token', `${PLAIN}-rotated`);
    expect(integrationRevision(t.db, p.id)).not.toBe(beforeSame);

    // A config change while the test ran.
    const beforeConfig = integrationRevision(t.db, p.id);
    updateIntegration(t.db, p.id, { config: { base_url: 'http://localhost:4100/v2' } });
    expect(recordTest(t.db, p.id, { ok: false, errorClass: 'AuthError' }, beforeConfig)).toMatchObject(fresh);

    // A cleared secret while the test ran.
    const beforeClear = integrationRevision(t.db, p.id);
    clearSecret(t.db, p.id, 'token');
    expect(recordTest(t.db, p.id, { ok: true }, beforeClear)).toMatchObject(fresh);
    expect(getIntegration(t.db, p.id)).toMatchObject(fresh);

    // A rename or an enable is not a change the test result depends on.
    const now = integrationRevision(t.db, p.id);
    updateIntegration(t.db, p.id, { name: 'Dentrix main' });
    setEnabled(t.db, p.id, true);
    expect(integrationRevision(t.db, p.id)).toBe(now);

    // With a revision taken after the last change, the result is recorded.
    expect(recordTest(t.db, p.id, { ok: true, summary: '11 of 11 actions available' }, now)).toMatchObject({
      status: 'ok',
      last_test_summary: '11 of 11 actions available',
      last_tested_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
  });
});
