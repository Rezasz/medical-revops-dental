// The workflow store (spec §6.5 "Model"): one row per workflow and an append-only version per edit. A cadence's write
// also sets its batch cap in the gate's `outreach_batch_caps` in the same transaction, so the cap a view shows is the
// one the gate enforces (FD-16's re-review D; PM consult 26). Logs carry keys and ids only.

import type { CadenceKind, CadenceSettings, PatternSettings, SettingsIssue } from '../contracts.js';
import type { Actor } from '../conversations/types.js';
import { parseJson, type Db } from '../db/core.js';
import type { Logger } from '../deps.js';
import { nowIso } from '../lib/clock.js';
import { AUDIENCES } from './audiences.js';
import { PATTERN_ENGINES } from './engines.js';
import { WORKFLOW_SEEDS } from './seeds.js';
import { checkCadenceSettings, SettingsError, zodIssues } from './templates.js';
import { replanRuns } from './runs.js';
import { WorkflowError, type AudienceDef, type PatternEngine, type WorkflowRecord, type WorkflowSeed } from './types.js';

export { WorkflowError };

export const CAPS_SETTING = 'outreach_batch_caps';

export interface StoreOpts {
  audiences?: readonly AudienceDef[];
  engines?: readonly PatternEngine[];
  log?: Pick<Logger, 'warn'>;
}

interface WorkflowRaw {
  id: number;
  key: string;
  pattern: WorkflowRecord['pattern'];
  kind: CadenceKind | null;
  name: string;
  status: WorkflowRecord['status'];
  version: number;
  settings: string;
}

const SELECT = `SELECT w.id, w.key, w.pattern, w.kind, w.name, w.status, w.version, v.settings
  FROM workflows w JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.version`;

const recordOf = (r: WorkflowRaw): WorkflowRecord => ({ ...r, settings: parseJson<unknown>(r.settings, null) });

/** IMMEDIATE takes the write lock before the first read, so a read-modify-write cannot interleave with another connection. */
function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

export function getWorkflow(db: Db, key: string): WorkflowRecord | null {
  const row = db.prepare(`${SELECT} WHERE w.key = ?`).get(key) as WorkflowRaw | undefined;
  return row ? recordOf(row) : null;
}

/** Every workflow but the archived, oldest first (FD-51, FD-54, FD-59). */
export function listWorkflows(db: Db): WorkflowRecord[] {
  return (db.prepare(`${SELECT} WHERE w.status != 'archived' ORDER BY w.id`).all() as WorkflowRaw[]).map(recordOf);
}

const engineFor = (engines: readonly PatternEngine[], pattern: WorkflowRecord['pattern']): PatternEngine | null =>
  engines.find((e) => e.pattern === pattern) ?? null;

/** The codes a pattern engine's own refinement may name (an issue's message), kept as they are: zod calls them `custom`. */
const ENGINE_CODES = ['unknown_team'] as const satisfies readonly SettingsIssue['code'][];
const engineCode = (message: string): (typeof ENGINE_CODES)[number] | null => ENGINE_CODES.find((c) => c === message) ?? null;

/**
 * A workflow's settings checked for its pattern: a cadence's whole check, else its engine's schema (path = the param).
 * With `opts.key` and an engine that has `settingsFor`, the settings are parsed with that key's schema, and a key the
 * engine has none for is refused (a copy, whose new key no check or kind has, never gets in this way). Without either,
 * the engine's key-less `settings`.
 */
export function checkSettings(db: Db, pattern: WorkflowRecord['pattern'], raw: unknown, opts: StoreOpts & { key?: string } = {}): CadenceSettings | PatternSettings {
  if (pattern === 'cadence') return checkCadenceSettings(db, raw, opts.audiences ?? AUDIENCES).settings;
  const engine = engineFor(opts.engines ?? PATTERN_ENGINES, pattern);
  if (!engine) throw new SettingsError([{ path: 'settings', code: 'invalid' }]);
  let schema = engine.settings;
  if (opts.key !== undefined && engine.settingsFor) {
    const keyed = engine.settingsFor(opts.key, db);
    if (keyed === null) throw new SettingsError([{ path: 'settings', code: 'invalid' }]);
    schema = keyed;
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const base = zodIssues(parsed.error);
    throw new SettingsError(
      parsed.error.issues.map((i, n): SettingsIssue => {
        const code = i.code === 'custom' ? engineCode(i.message) : null;
        return code !== null ? { path: base[n]?.path ?? 'settings', code } : (base[n] ?? { path: 'settings', code: 'invalid' });
      }),
    );
  }
  return parsed.data as PatternSettings;
}

// ───────────── batch caps ─────────────

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Every cadence's own daily cap, from its current version. */
function cadenceCaps(db: Db): Record<string, number> {
  const caps: Record<string, number> = {};
  const rows = db.prepare(`${SELECT} WHERE w.pattern = 'cadence'`).all() as WorkflowRaw[];
  for (const r of rows) {
    const cap = parseJson<{ daily_cap?: unknown } | null>(r.settings, null)?.daily_cap;
    if (Number.isSafeInteger(cap) && (cap as number) >= 1) caps[r.key] = cap as number;
  }
  return caps;
}

/**
 * Sets `outreach_batch_caps[key] = cap`, keeping every other key as stored. Called inside the caller's transaction.
 * A stored value that is not a map holds every workflow at 0 in the gate: it is rebuilt from every cadence's own cap,
 * never the gate's default.
 */
export function writeBatchCap(db: Db, key: string, cap: number, log?: Pick<Logger, 'warn'>): void {
  const raw = (db.prepare('SELECT value FROM settings WHERE key = ?').get(CAPS_SETTING) as { value: string } | undefined)?.value;
  const stored: unknown = raw === undefined ? {} : parseJson<unknown>(raw, null);
  let caps: Record<string, unknown>;
  if (isMap(stored)) caps = { ...stored };
  else {
    caps = cadenceCaps(db);
    log?.warn({ setting: CAPS_SETTING, rebuilt: true }, 'workflow batch caps');
  }
  caps[key] = cap;
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(CAPS_SETTING, JSON.stringify(caps));
}

// ───────────── writes ─────────────

const actorColumns = (actor: Actor): [string, number | null] => [actor.kind, actor.kind === 'staff' ? actor.id : null];

function insertVersion(db: Db, workflowId: number, version: number, settings: unknown, actor: Actor, at: string): void {
  const [kind, id] = actorColumns(actor);
  db.prepare('INSERT INTO workflow_versions (workflow_id, version, settings, created_by_kind, created_by_id, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    workflowId,
    version,
    JSON.stringify(settings),
    kind,
    id,
    at,
  );
}

/** A new version of the settings, in one transaction with the batch cap and the re-plan. Throws SettingsError or WorkflowError. */
export function saveSettings(
  db: Db,
  key: string,
  settings: unknown,
  actor: Actor,
  opts: StoreOpts & { name?: string; description?: string } = {},
): WorkflowRecord {
  const found = getWorkflow(db, key);
  if (!found || found.status === 'archived') throw new WorkflowError('not_found');
  const checked = found.pattern === 'cadence' ? checkCadenceSettings(db, settings, opts.audiences ?? AUDIENCES) : null;
  // A cadence keeps the kind it was created with: the gate's priority and the in_other_run filter read the stored kind.
  if (checked && checked.audience.kind !== found.kind) throw new SettingsError([{ path: 'audience.key', code: 'invalid' }]);
  const cadence = checked?.settings ?? null;
  const parsed = cadence ?? checkSettings(db, found.pattern, settings, { ...opts, key: found.key });
  return write(db, () => {
    const cur = getWorkflow(db, key);
    if (!cur || cur.status === 'archived') throw new WorkflowError('not_found');
    const at = nowIso();
    const version = cur.version + 1;
    insertVersion(db, cur.id, version, parsed, actor, at);
    db.prepare('UPDATE workflows SET version = ?, name = coalesce(?, name), description = coalesce(?, description), updated_at = ? WHERE id = ?').run(
      version,
      opts.name ?? null,
      opts.description ?? null,
      at,
      cur.id,
    );
    if (cadence) {
      writeBatchCap(db, key, cadence.daily_cap, opts.log);
      // An edit re-plans the active runs by their last offset, in the same transaction.
      replanRuns(db, cur.id, cadence);
    }
    return getWorkflow(db, key) as WorkflowRecord;
  });
}

/** A new workflow, off, at version 1; a cadence's cap is written with it (a copy keeps its source's cap). */
export function insertWorkflow(
  db: Db,
  w: { key: string; name: string; description: string; pattern: WorkflowRecord['pattern']; kind: CadenceKind | null; status: 'on' | 'off'; seeded: boolean; banner: string | null },
  settings: CadenceSettings | PatternSettings,
  actor: Actor,
  log?: Pick<Logger, 'warn'>,
): WorkflowRecord {
  return write(db, () => {
    const at = nowIso();
    const info = db
      .prepare(
        `INSERT INTO workflows (key, pattern, kind, name, description, status, version, banner, seeded, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(w.key, w.pattern, w.kind, w.name, w.description, w.status, w.banner, w.seeded ? 1 : 0, at, at);
    insertVersion(db, Number(info.lastInsertRowid), 1, settings, actor, at);
    if (w.pattern === 'cadence' && typeof settings.daily_cap === 'number') writeBatchCap(db, w.key, settings.daily_cap, log);
    return getWorkflow(db, w.key) as WorkflowRecord;
  });
}

/**
 * Seven or more digits in a row read as a phone number (the audit log refuses them, audit/index.ts). The key no longer
 * comes from the name, but a name is still a stored display field, and one holding a phone number is a patient's
 * detail in it: refused (SettingsError on `name`).
 */
const DIGIT_RUN = /\d{7,}/;
const RESERVED_KEYS: readonly string[] = ['audiences', 'runs', 'blank', 'lifecycle'];

export function checkName(name: string): void {
  if (DIGIT_RUN.test(name)) throw new SettingsError([{ path: 'name', code: 'digit_run' }]);
}

/**
 * A created workflow's key: `<kind>_<n>`, `n` the lowest integer from 2 up that no workflow row holds, archived rows
 * included, so a key is never handed out twice. It carries no free text: keys reach audit targets and details, request
 * lines and the reply hint's `via` (PM consult 28). Never `audiences`, `lifecycle`, `runs` (route segments) or `blank` (what
 * `workflow.create` audits as `from` for a blank create). Seeds keep their own keys and never come here.
 */
export function keyFor(db: Db, kind: CadenceKind): string {
  const taken = (k: string): boolean => RESERVED_KEYS.includes(k) || db.prepare('SELECT 1 FROM workflows WHERE key = ?').get(k) !== undefined;
  for (let n = 2; ; n += 1) if (!taken(`${kind}_${n}`)) return `${kind}_${n}`;
}

export function setStatus(db: Db, key: string, status: 'on' | 'off'): WorkflowRecord {
  return write(db, () => {
    const cur = getWorkflow(db, key);
    if (!cur || cur.status === 'archived') throw new WorkflowError('not_found');
    db.prepare('UPDATE workflows SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), cur.id);
    return getWorkflow(db, key) as WorkflowRecord;
  });
}

/** Archives a workflow: seeded ones can only be switched off (409 seeded). Its active and paused runs stop. */
export function archiveWorkflow(db: Db, key: string): void {
  write(db, () => {
    const row = db.prepare('SELECT id, seeded, status FROM workflows WHERE key = ?').get(key) as { id: number; seeded: number; status: string } | undefined;
    if (!row || row.status === 'archived') throw new WorkflowError('not_found');
    if (row.seeded === 1) throw new WorkflowError('seeded');
    const at = nowIso();
    db.prepare("UPDATE workflows SET status = 'archived', updated_at = ? WHERE id = ?").run(at, row.id);
    db.prepare(
      `UPDATE workflow_runs SET state = 'exited', exit_reason = 'stopped', next_due_at = NULL, claimed_by = NULL, claim_until = NULL,
         ended_at = ?, updated_at = ? WHERE workflow_id = ? AND state IN ('active', 'paused')`,
    ).run(at, at, row.id);
  });
}

// ───────────── seeds ─────────────

export interface SeedResult {
  written: string[];
  skipped: { key: string; codes: string[] }[];
}

/**
 * Writes each seed whose key is absent, once, and never over an edit. `on` only under the atlantic profile with
 * `on_in_atlantic`. A seed whose settings fail the check is skipped with a warning naming its key and its issues' codes,
 * never a template; the others are written.
 */
export function seedWorkflows(db: Db, profile: 'none' | 'atlantic', seeds: readonly WorkflowSeed[] = WORKFLOW_SEEDS, opts: StoreOpts = {}): SeedResult {
  const out: SeedResult = { written: [], skipped: [] };
  const system: Actor = { kind: 'system' };
  for (const seed of seeds) {
    if (db.prepare('SELECT 1 FROM workflows WHERE key = ?').get(seed.key)) continue;
    let settings: CadenceSettings | PatternSettings;
    try {
      settings = checkSettings(db, seed.pattern, seed.settings, { ...opts, key: seed.key });
    } catch (err) {
      if (!(err instanceof SettingsError)) throw err;
      const codes = [...new Set(err.issues.map((i) => i.code))];
      out.skipped.push({ key: seed.key, codes });
      opts.log?.warn({ key: seed.key, codes }, 'workflow seed skipped');
      continue;
    }
    const status = profile === 'atlantic' && seed.on_in_atlantic ? 'on' : 'off';
    insertWorkflow(
      db,
      { key: seed.key, name: seed.name, description: seed.description, pattern: seed.pattern, kind: seed.kind, status, seeded: true, banner: seed.banner },
      settings,
      system,
      opts.log,
    );
    out.written.push(seed.key);
  }
  return out;
}
