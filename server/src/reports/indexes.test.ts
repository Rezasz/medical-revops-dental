import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import type { Db } from '../db/core.js';
import { EPISODE_STARTS_SQL } from './episodes.js';

let tmp: TmpDb;
beforeEach(() => {
  tmp = tmpDb();
});
afterEach(() => tmp.cleanup());

/** The plan of a query: one line per step, as SQLite words it. */
function plan(db: Db, sql: string, ...params: unknown[]): string[] {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail);
}

// FD-100's owner list audit query, copied as it is at server/src/inbox/actions.ts:453 (recordListRead).
const OWNER_LIST_AUDIT = "SELECT 1 FROM audit_log WHERE action = 'conversation.list' AND actor_kind = 'break_glass' AND at > ? LIMIT 1";

describe('indexes', () => {
  it("EXPLAIN QUERY PLAN uses audit_log_action_at for FD-100's owner list audit query (copied from its file), and conversation_events_type_at for the episode query", () => {
    const audit = plan(tmp.db, OWNER_LIST_AUDIT, '2026-11-10T00:00:00.000Z');
    expect(audit.join('\n')).toContain('USING INDEX audit_log_action_at');
    expect(audit.join('\n')).not.toContain('SCAN audit_log');

    const starts = plan(tmp.db, EPISODE_STARTS_SQL, '2026-11-10T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 20_001);
    expect(starts.join('\n')).toContain('USING INDEX conversation_events_type_at');
    expect(starts.join('\n')).not.toContain('SCAN conversation_events');
  });
});
