// The integrations store (spec §6.2): one row per integration, its secrets sealed under SETTINGS_KEY. Views say
// whether each secret is set, never its value; readSecret is for server code only and never reaches a route.
// Callers that change a row audit it in the same transaction (routes/integrations.ts).

import type { IntegrationKind, IntegrationStatus, IntegrationView } from '../contracts.js';
import { createHash } from 'node:crypto';
import { parseJson, tx, type Db } from '../db/core.js';
import { realNowMs } from '../lib/clock.js';
import { openSecret, sealSecret } from './crypto.js';
import { PROVIDERS, type ProviderSpec } from './providers.js';

export type { IntegrationView } from '../contracts.js';

/** Errors carry field and key names only, never a submitted value. */
export class IntegrationNotFoundError extends Error {
  override name = 'IntegrationNotFoundError';
}
export class UnknownProviderError extends Error {
  override name = 'UnknownProviderError';
}
export class InvalidConfigError extends Error {
  override name = 'InvalidConfigError';
}
export class InvalidRoleError extends Error {
  override name = 'InvalidRoleError';
}
export class UnknownSecretError extends Error {
  override name = 'UnknownSecretError';
}
export class NameTakenError extends Error {
  override name = 'NameTakenError';
}
/** Another enabled connector or channel already holds this role. */
export class RoleTakenError extends Error {
  override name = 'RoleTakenError';
}
/** Another enabled LLM row of this provider already holds its key (FD-83: one enabled key per provider). */
export class ProviderTakenError extends Error {
  override name = 'ProviderTakenError';
}

export type IntegrationTestResult = { ok: true; summary?: string } | { ok: false; errorClass: string; summary?: string };

interface IntegrationRow {
  id: number;
  kind: IntegrationKind;
  provider: string;
  role: string | null;
  name: string;
  config: string;
  enabled: number;
  status: IntegrationStatus;
  last_tested_at: string | null;
  last_error_class: string | null;
  last_test_summary: string | null;
}

export const MAX_TEST_SUMMARY = 200;
const ERROR_CLASS = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

// Real time: these record when an admin changed or tested a connection, which a demo-time jump must not move.
const stamp = (): string => new Date(realNowMs()).toISOString();

/** Binds a sealed value to its row and field. */
const aadFor = (id: number, name: string): string => `integration:${id}:${name}`;

/** A secret or config change makes the last test result stale; when it was taken stays on record. */
function markUntested(db: Db, id: number): void {
  db.prepare(`UPDATE integrations SET status = 'untested', last_error_class = NULL, last_test_summary = NULL WHERE id = ?`).run(id);
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE';
}

function providerOf(provider: string): ProviderSpec | undefined {
  return Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : undefined;
}

function rowOf(db: Db, id: number): IntegrationRow {
  const row = db.prepare('SELECT * FROM integrations WHERE id = ?').get(id) as IntegrationRow | undefined;
  if (!row) throw new IntegrationNotFoundError('integration not found');
  return row;
}

function specOf(row: IntegrationRow): ProviderSpec {
  const spec = providerOf(row.provider);
  if (!spec) throw new UnknownProviderError('integration provider is not registered');
  return spec;
}

function parseConfig(spec: ProviderSpec, config: unknown): Record<string, unknown> {
  const parsed = spec.config.safeParse(config ?? {});
  if (parsed.success) return parsed.data;
  const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'config'))];
  throw new InvalidConfigError(`invalid config: ${fields.join(', ')}`);
}

function toView(db: Db, row: IntegrationRow): IntegrationView {
  const stored = db
    .prepare('SELECT name, updated_at FROM integration_secrets WHERE integration_id = ? ORDER BY name')
    .all(row.id) as { name: string; updated_at: string }[];
  const updated = new Map(stored.map((s) => [s.name, s.updated_at]));
  const declared = providerOf(row.provider)?.secrets ?? [];
  const names = [...declared, ...stored.map((s) => s.name).filter((n) => !declared.includes(n))];
  return {
    id: row.id,
    kind: row.kind,
    provider: row.provider,
    role: row.role,
    name: row.name,
    config: parseJson<Record<string, unknown>>(row.config, {}),
    enabled: row.enabled === 1,
    status: row.status,
    last_tested_at: row.last_tested_at,
    last_error_class: row.last_error_class,
    last_test_summary: row.last_test_summary,
    secrets: names.map((name) => ({ name, set: updated.has(name), updated_at: updated.get(name) ?? null })),
  };
}

export function listIntegrations(db: Db): IntegrationView[] {
  const rows = db.prepare('SELECT * FROM integrations ORDER BY kind, name, id').all() as IntegrationRow[];
  return rows.map((r) => toView(db, r));
}

export function getIntegration(db: Db, id: number): IntegrationView | null {
  const row = db.prepare('SELECT * FROM integrations WHERE id = ?').get(id) as IntegrationRow | undefined;
  return row ? toView(db, row) : null;
}

/** Validates the provider, kind, role and config (by the provider's schema). Created disabled and untested. */
export function createIntegration(
  db: Db,
  input: { kind: IntegrationKind; provider: string; role?: string | null; name: string; config: unknown },
): IntegrationView {
  const spec = providerOf(input.provider);
  if (!spec || spec.kind !== input.kind) throw new UnknownProviderError('unknown provider for this kind');
  const role = input.role ?? null;
  if (spec.roles ? role === null || !spec.roles.includes(role) : role !== null) {
    throw new InvalidRoleError('role is not one this provider holds');
  }
  const config = parseConfig(spec, input.config);
  const at = stamp();
  try {
    const id = Number(
      db
        .prepare(
          `INSERT INTO integrations (kind, provider, role, name, config, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(input.kind, input.provider, role, input.name, JSON.stringify(config), at, at).lastInsertRowid,
    );
    return toView(db, rowOf(db, id));
  } catch (err) {
    if (isUniqueViolation(err)) throw new NameTakenError('an integration with that name exists');
    throw err;
  }
}

export function updateIntegration(db: Db, id: number, patch: { name?: string; config?: unknown }): IntegrationView {
  const row = rowOf(db, id);
  const config = patch.config === undefined ? row.config : JSON.stringify(parseConfig(specOf(row), patch.config));
  try {
    db.prepare('UPDATE integrations SET name = ?, config = ?, updated_at = ? WHERE id = ?').run(patch.name ?? row.name, config, stamp(), id);
  } catch (err) {
    if (isUniqueViolation(err)) throw new NameTakenError('an integration with that name exists');
    throw err;
  }
  if (config !== row.config) markUntested(db, id);
  return toView(db, rowOf(db, id));
}

/**
 * The one-per-role and one-key-per-provider rules live in partial unique indexes, so they hold across connections and
 * concurrent admins.
 */
export function setEnabled(db: Db, id: number, enabled: boolean): IntegrationView {
  const row = rowOf(db, id);
  try {
    db.prepare('UPDATE integrations SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, stamp(), id);
  } catch (err) {
    if (isUniqueViolation(err) && row.kind === 'llm') throw new ProviderTakenError('another enabled key of this provider exists');
    if (isUniqueViolation(err)) throw new RoleTakenError('another enabled integration holds this role');
    throw err;
  }
  return toView(db, rowOf(db, id));
}

function checkSecretName(row: IntegrationRow, name: string): void {
  if (!specOf(row).secrets.includes(name)) throw new UnknownSecretError('this provider does not take that secret');
}

export function setSecret(db: Db, key: Buffer, id: number, name: string, value: string): void {
  const row = rowOf(db, id);
  checkSecretName(row, name);
  const sealed = sealSecret(value, key, aadFor(id, name));
  db.prepare(
    `INSERT INTO integration_secrets (integration_id, name, sealed, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (integration_id, name) DO UPDATE SET sealed = excluded.sealed, updated_at = excluded.updated_at`,
  ).run(id, name, sealed, stamp());
  markUntested(db, id);
}

export function clearSecret(db: Db, id: number, name: string): void {
  const row = rowOf(db, id);
  checkSecretName(row, name);
  const { changes } = db.prepare('DELETE FROM integration_secrets WHERE integration_id = ? AND name = ?').run(id, name);
  if (changes > 0) markUntested(db, id);
}

/** Server-internal only; never reaches a route. Null when unset; SecretOpenError when the sealed value does not open. */
export function readSecret(db: Db, key: Buffer, id: number, name: string): string | null {
  const sealed = db
    .prepare('SELECT sealed FROM integration_secrets WHERE integration_id = ? AND name = ?')
    .pluck()
    .get(id, name) as string | undefined;
  return sealed === undefined ? null : openSecret(sealed, key, aadFor(id, name));
}

/**
 * What a test result depends on: the row's config and each secret's sealed value. Every seal draws a fresh IV, so
 * setting a secret, even to the same value, changes it; a rename or an enable does not.
 */
export function integrationRevision(db: Db, id: number): string {
  const row = rowOf(db, id);
  const secrets = db
    .prepare('SELECT name, sealed FROM integration_secrets WHERE integration_id = ? ORDER BY name')
    .all(id) as { name: string; sealed: string }[];
  return createHash('sha256')
    .update(JSON.stringify([row.config, secrets.map((s) => [s.name, s.sealed])]))
    .digest('hex');
}

/**
 * Stores the outcome when the integration is unchanged since `revision` was taken (before the test ran); otherwise it
 * leaves the row as it is, untested since the change. An error class that is not a plain name is kept as "Error"; the
 * summary is cut to 200 characters.
 */
export function recordTest(db: Db, id: number, result: IntegrationTestResult, revision: string): IntegrationView {
  return tx(db, () => {
    rowOf(db, id);
    if (integrationRevision(db, id) !== revision) return toView(db, rowOf(db, id));
    const errorClass = result.ok ? null : ERROR_CLASS.test(result.errorClass) ? result.errorClass : 'Error';
    const summary = result.summary ? result.summary.slice(0, MAX_TEST_SUMMARY) : null;
    db.prepare(
      `UPDATE integrations SET status = ?, last_tested_at = ?, last_error_class = ?, last_test_summary = ? WHERE id = ?`,
    ).run(result.ok ? 'ok' : 'error', stamp(), errorClass, summary, id);
    return toView(db, rowOf(db, id));
  });
}
