import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import type { Db } from '../db/core.js';
import { KEEP_TABLES, RESET_SETTINGS, RESET_TABLES } from './resetTables.js';

let t: TmpDb;
beforeAll(() => {
  t = tmpDb();
});
afterAll(() => t.cleanup());

/** Every table of a migrated database, as the reset walks them: ordinary and virtual tables and their shadow tables, no sqlite_ internals. */
const tablesOf = (db: Db): string[] =>
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[];

describe('the reset lists', () => {
  it('every table is in exactly one list', () => {
    const tables = tablesOf(t.db);
    // The walk finds the schema, so a database that migrated to nothing cannot pass on empty lists.
    expect(tables.length).toBeGreaterThan(60);
    const inReset = new Set(RESET_TABLES);
    const inKeep = new Set(KEEP_TABLES);
    expect(RESET_TABLES.length, 'no duplicate in RESET_TABLES').toBe(inReset.size);
    expect(KEEP_TABLES.length, 'no duplicate in KEEP_TABLES').toBe(inKeep.size);
    const neither = tables.filter((n) => !inReset.has(n) && !inKeep.has(n));
    const both = tables.filter((n) => inReset.has(n) && inKeep.has(n));
    expect(neither, 'tables in no list').toEqual([]);
    expect(both, 'tables in both lists').toEqual([]);
    // A name that no migration creates is a stale entry, and a typo in it would make the clear throw.
    expect([...inReset, ...inKeep].filter((n) => !tables.includes(n)), 'entries that name no table').toEqual([]);
    // The settings keys are plain keys, listed once.
    expect(new Set(RESET_SETTINGS).size).toBe(RESET_SETTINGS.length);
    expect(RESET_SETTINGS.length).toBeGreaterThan(0);
  });

  it('audit_log, agents, sessions, settings, integrations and integration_secrets are kept', () => {
    for (const name of ['audit_log', 'agents', 'sessions', 'settings', 'integrations', 'integration_secrets']) {
      expect(KEEP_TABLES, name).toContain(name);
      expect(RESET_TABLES, name).not.toContain(name);
    }
    // The demo's own state is never reset by the reset: it is how the web reads the run
    expect(RESET_SETTINGS).not.toContain('demo_reset');
    // The conversations the reset exists to clear, so an empty RESET_TABLES cannot pass the test above by being kept
    for (const name of ['conversations', 'conversation_messages', 'send_log', 'channel_opt_outs', 'calls']) expect(RESET_TABLES, name).toContain(name);
  });

  it('every table with a foreign key into a cleared table is cleared', () => {
    const cleared = new Set(RESET_TABLES);
    let edges = 0;
    const kept: string[] = [];
    for (const table of tablesOf(t.db)) {
      const fks = t.db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as { table: string }[];
      for (const fk of fks) {
        if (!cleared.has(fk.table) || fk.table === table) continue;
        edges++;
        if (!cleared.has(table)) kept.push(`${table} -> ${fk.table}`);
      }
    }
    // Asserted first, so a walk that finds no foreign keys cannot pass.
    expect(edges).toBeGreaterThan(10);
    expect(kept).toEqual([]);
  });

  it('the only reset table a migration writes rows into is visibility_sync, which the reset puts back', () => {
    // A database migrated to head with nothing seeded: a reset table that holds a row here was written by a migration,
    // and the clear deletes it, so the run must put it back (as it does for 042's row) or the table must be kept.
    const holding = RESET_TABLES.filter((name) => (t.db.prepare(`SELECT COUNT(*) FROM "${name}"`).pluck().get() as number) > 0);
    expect(holding).toEqual(['visibility_sync']);
  });
});
