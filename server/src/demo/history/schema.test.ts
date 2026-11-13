import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../../test/helpers.js';

// Migration 052 (FD-78): the demo flag on the five tables history writes, and the two partial indexes demoNotice reads.

let tmp: TmpDb | null = null;
afterEach(() => {
  tmp?.cleanup();
  tmp = null;
});

const TABLES = ['conversations', 'calls', 'workflow_runs', 'waitlist_fills', 'callbacks'] as const;

describe('migration 052: demo history flags', () => {
  it('flags the five tables with a 0/1 column that defaults to 0, and indexes the flagged rows', () => {
    tmp = tmpDb();
    const { db } = tmp;
    for (const table of TABLES) {
      const col = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: string | null }[]).find(
        (c) => c.name === 'demo',
      );
      expect(col, `${table}.demo`).toMatchObject({ type: 'INTEGER', notnull: 1, dflt_value: '0' });
      const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").pluck().get(table) as string;
      expect(sql, `${table} check`).toMatch(/demo INTEGER NOT NULL DEFAULT 0 CHECK \(demo IN \(0, 1\)\)/);
    }

    // The indexes cover flagged rows only, on the columns demoNotice counts by.
    const index = (name: string) => db.prepare("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(name) as { tbl_name: string; sql: string } | undefined;
    expect(index('conversations_demo_created')).toMatchObject({ tbl_name: 'conversations' });
    expect(index('conversations_demo_created')?.sql).toMatch(/\(created_at\)\s+WHERE demo = 1/);
    expect(index('calls_demo_started')).toMatchObject({ tbl_name: 'calls' });
    expect(index('calls_demo_started')?.sql).toMatch(/\(started_at\)\s+WHERE demo = 1/);

    // A live row is unflagged without saying so, and the flag takes only 0 and 1.
    const at = '2026-11-10T17:00:00.000Z';
    const insert = (demo: number | undefined): void => {
      db.prepare(
        `INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at${demo === undefined ? '' : ', demo'})
         VALUES ('patient', 'sms', ?, ?, ?, ?${demo === undefined ? '' : ', ?'})`,
      ).run(...[`+1602555010${demo ?? 9}`, at, at, at, ...(demo === undefined ? [] : [demo])]);
    };
    insert(undefined);
    insert(1);
    expect(db.prepare('SELECT address, demo FROM conversations ORDER BY id').all()).toEqual([
      { address: '+16025550109', demo: 0 },
      { address: '+16025550101', demo: 1 },
    ]);
    expect(() => insert(2)).toThrow(/CHECK/);
  });
});
