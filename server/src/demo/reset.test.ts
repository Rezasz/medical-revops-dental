import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { seedAgent, tmpDbFrom, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { openHistoryRig, SEED, type HistoryRig } from '../../test/history-rig.js';
import type { AuditInput } from '../audit/index.js';
import type { Db } from '../db/core.js';
import { demoOffsetMs, setDemoOffsetMs } from '../lib/clock.js';
import { saveDemoOffset } from '../practice/demoTime.js';
import { generateHistory } from './history/run.js';
import { clearDemoData, RESET_CONFIRM, resetBlock } from './reset.js';
import { KEEP_TABLES, RESET_TABLES } from './resetTables.js';

// The clear (FD-87 Part 1): a real database, migrated to head, holding FD-78's history (28 days, the plan's shortest;
// the bound at 91 days is measured by a script, not here) and live rows beside it. The clock is the rig's, frozen at
// Tuesday 10:00 in the practice's zone.

const DAY = 86_400_000;
const LIVE = '+16025550199';
const ALLOWED = '+16025550142';
const NOT_ALLOWED = '+16025550143';
const AFTER = '+16025550198';

let rig: HistoryRig;
let populated: { deps: TestDeps; cleanup(): Promise<void> };
let staffId: number;
beforeAll(async () => {
  rig = await openHistoryRig({ growth: true });
  populated = rig.fresh();
  const { db } = populated.deps;
  staffId = seedAgent(db, { first_name: 'Quill', last_name: 'Invented', role: 'admin' }).id;
  const stamp = '2026-11-10T16:00:00.000Z';
  // A live thread on a number the invented callers do not use, with a message, a send record and its event
  const conversation = Number(
    db
      .prepare(`INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', ?, ?, ?, ?)`)
      .run(LIVE, stamp, stamp, stamp).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO conversation_messages (conversation_id, kind, direction, author_kind, body, created_at, updated_at) VALUES (?, 'message', 'in', 'patient', 'Invented question', ?, ?)`,
  ).run(conversation, stamp, stamp);
  db.prepare(
    `INSERT INTO send_log (conversation_id, channel, address_key, kind, author_kind, outcome, practice_day, at) VALUES (?, 'sms', 'live-address-key', 'reply', 'staff', 'sent', '2026-11-10', ?)`,
  ).run(conversation, stamp);
  // One allowlisted number, opted out on two channels, and two numbers that are not on the list
  db.prepare(`INSERT INTO demo_allowlist (phone, label, added_by, added_at) VALUES (?, 'Invented tester', ?, ?)`).run(ALLOWED, staffId, stamp);
  const optOut = db.prepare(`INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES (?, ?, ?)`);
  for (const [channel, address] of [['sms', ALLOWED], ['whatsapp', ALLOWED], ['sms', NOT_ALLOWED], ['email', 'invented@example.test']]) optOut.run(channel, address, stamp);
  // Settings the reset deletes, and one it keeps
  const setting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  for (const key of ['demo_night', 'ads_leads_cursor', 'survey_cursor', 'waitlist_fill_since', 'demo_reset']) setting.run(key, '"invented"');
  await generateHistory(populated.deps, { seed: SEED, days: 28, actor: { kind: 'system' } });
}, 180_000);
afterAll(async () => {
  await populated?.cleanup();
  await rig?.close();
});

const copies: TmpDb[] = [];
/** A copy of the populated database on its own file, so each test clears its own. */
function copyOfPopulated(): Db {
  const { db } = populated.deps;
  const copy = tmpDbFrom({ db, dir: '', file: '', cleanup: () => undefined });
  copies.push(copy);
  return copy.db;
}
afterEach(() => {
  setDemoOffsetMs(0);
  for (const c of copies.splice(0)) c.cleanup();
});

const ACTOR = (): AuditInput['actor'] => ({ kind: 'staff', id: staffId });
const count = (db: Db, table: string): number => db.prepare(`SELECT COUNT(*) FROM "${table}"`).pluck().get() as number;
/** Every row as JSON, sorted: a shadow table has no rowid to order by, and an unchanged table must read the same twice. */
const rows = (db: Db, table: string): string[] => db.prepare(`SELECT * FROM "${table}"`).all().map((r) => JSON.stringify(r)).sort();
/** The audit log's rows in id order, which its own ids give. */
const auditRows = (db: Db): { id: number; actor_kind: string; actor_id: number | null; action: string; target_kind: string | null; target_id: string | null; detail: string }[] =>
  db.prepare('SELECT * FROM audit_log ORDER BY id').all() as ReturnType<typeof auditRows>;
const triggers = (db: Db): { name: string; sql: string }[] => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all() as { name: string; sql: string }[];
const settingsOf = (db: Db): [string, string][] => db.prepare('SELECT key, value FROM settings ORDER BY key').all().map((r) => [(r as { key: string }).key, (r as { value: string }).value]);

describe('clearDemoData', () => {
  it('clears every reset table and leaves each kept table identical', () => {
    const db = copyOfPopulated();
    const before = Object.fromEntries(RESET_TABLES.map((t) => [t, count(db, t)]));
    // Asserted first, so a fixture that holds no history cannot pass on empty tables
    expect(RESET_TABLES.filter((t) => before[t]! > 0).length, 'reset tables that hold rows').toBeGreaterThan(20);
    for (const t of ['conversations', 'conversation_messages', 'conversation_events', 'send_log', 'calls', 'workflow_runs', 'site_daily']) expect(before[t], t).toBeGreaterThan(0);
    const keptBefore = Object.fromEntries(KEEP_TABLES.filter((t) => t !== 'settings' && t !== 'audit_log').map((t) => [t, rows(db, t)]));
    for (const t of ['agents', 'integrations', 'crm_patients', 'workflows', 'site_pages']) expect(keptBefore[t]!.length, `kept ${t}`).toBeGreaterThan(0);
    const settingsBefore = settingsOf(db);

    const cleared = clearDemoData(db, ACTOR(), { history: true });

    // One count per reset table, each the rows that table held (channel_opt_outs keeps two, so it deletes two fewer)
    expect(Object.keys(cleared).sort()).toEqual([...RESET_TABLES].sort());
    expect(cleared).toEqual({ ...before, channel_opt_outs: before.channel_opt_outs! - 2 });
    for (const t of RESET_TABLES.filter((n) => n !== 'channel_opt_outs')) expect(count(db, t), t).toBe(0);
    for (const [t, was] of Object.entries(keptBefore)) expect(rows(db, t), `kept ${t}`).toEqual(was);
    // Settings: only the reset's keys and the demo offset move
    const gone = ['demo_history', 'demo_night', 'ads_leads_cursor', 'survey_cursor', 'waitlist_fill_since'];
    expect(settingsBefore.filter(([k]) => gone.includes(k)).length, 'reset keys present before').toBe(gone.length);
    expect(settingsOf(db).filter(([k]) => gone.includes(k))).toEqual([]);
    const rest = (s: [string, string][]): [string, string][] => s.filter(([k]) => !gone.includes(k) && k !== 'demo_offset_ms');
    expect(rest(settingsOf(db))).toEqual(rest(settingsBefore));
    expect(settingsOf(db).find(([k]) => k === 'demo_reset')).toEqual(['demo_reset', '"invented"']);
  });

  it('triggers come back word for word and still refuse a delete', () => {
    const db = copyOfPopulated();
    const before = triggers(db);
    // The two append-only logs among the cleared tables carry triggers, so the drop and the re-create are exercised
    expect(before.map((t) => t.name)).toEqual(expect.arrayContaining(['conversation_events_no_delete', 'conversation_events_no_update', 'treatment_reasons_no_delete', 'treatment_reasons_no_update']));
    expect(count(db, 'conversation_events')).toBeGreaterThan(0);

    clearDemoData(db, ACTOR(), { history: false });

    // The clear ran past the append-only log (it would refuse the delete if its trigger had stayed), and the triggers are as they were
    expect(count(db, 'conversation_events')).toBe(0);
    expect(count(db, 'treatment_reasons')).toBe(0);
    expect(triggers(db)).toEqual(before);
    // A row written after the clear is protected again
    const stamp = '2026-11-10T16:00:00.000Z';
    const id = Number(db.prepare(`INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at) VALUES ('patient', 'sms', ?, ?, ?, ?)`).run(AFTER, stamp, stamp, stamp).lastInsertRowid);
    db.prepare(`INSERT INTO conversation_events (conversation_id, at, actor_kind, type) VALUES (?, ?, 'system', 'note')`).run(id, stamp);
    expect(() => db.prepare('DELETE FROM conversation_events').run()).toThrow(/conversation_events is append-only/);
    expect(() => db.prepare("UPDATE conversation_events SET type = 'x'").run()).toThrow(/conversation_events is append-only/);
    expect(count(db, 'conversation_events')).toBe(1);
  });

  it('a failure in the middle rolls back everything, the triggers too', () => {
    const db = copyOfPopulated();
    saveDemoOffset(db, 2 * DAY);
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[]);
    const everyRow = (): Record<string, number> => Object.fromEntries(names.map((t) => [t, count(db, t)]));
    const before = { rows: everyRow(), triggers: triggers(db), settings: settingsOf(db), audit: auditRows(db) };
    expect(before.rows.conversations, 'conversations before').toBeGreaterThan(0);
    expect(RESET_TABLES.indexOf('calls'), 'calls is in the list').toBeGreaterThan(20);
    // A table that does not exist after the first twenty-odd that do: the clear is half done when it throws
    const middle = RESET_TABLES.indexOf('calls') + 1;
    const tables = [...RESET_TABLES.slice(0, middle), 'no_such_table', ...RESET_TABLES.slice(middle)];
    expect(tables.slice(0, middle).length).toBeGreaterThan(20);

    expect(() => clearDemoData(db, ACTOR(), { history: true, tables })).toThrow(/no_such_table/);

    expect(everyRow()).toEqual(before.rows);
    expect(triggers(db)).toEqual(before.triggers);
    expect(settingsOf(db)).toEqual(before.settings);
    expect(auditRows(db)).toEqual(before.audit);
    // The offset is back in memory too: saveDemoOffset had moved it before the throw
    expect(demoOffsetMs()).toBe(2 * DAY);
  });

  it('the audit row and the demo_offset change are written with it; older audit rows remain', () => {
    const db = copyOfPopulated();
    saveDemoOffset(db, 2 * DAY);
    const older = auditRows(db);
    expect(older.length, 'audit rows before').toBeGreaterThan(0);

    clearDemoData(db, ACTOR(), { history: true });

    expect(demoOffsetMs()).toBe(0);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'demo_offset_ms'").pluck().get()).toBe('0');
    const after = auditRows(db);
    expect(after.slice(0, older.length)).toEqual(older);
    expect(after.slice(older.length).map((r) => ({ actor_kind: r.actor_kind, actor_id: r.actor_id, action: r.action, target_kind: r.target_kind, target_id: r.target_id, detail: JSON.parse(r.detail) as unknown }))).toEqual([
      { actor_kind: 'staff', actor_id: staffId, action: 'settings.change', target_kind: null, target_id: null, detail: { key: 'demo_offset' } },
      { actor_kind: 'staff', actor_id: staffId, action: 'demo.reset', target_kind: 'demo', target_id: 'reset', detail: { history: 'on' } },
    ]);

    // Without the history, the row says off; and the audit log survives a second reset as well
    clearDemoData(db, ACTOR(), { history: false });
    const last = auditRows(db).at(-1);
    expect(last).toMatchObject({ action: 'demo.reset', detail: '{"history":"off"}' });
    expect(count(db, 'audit_log')).toBe(older.length + 4);
  });

  it('allowlisted opt-outs survive; the rest go', () => {
    const db = copyOfPopulated();
    // Voice stores the E.164 form, like sms: its opt-out for the allowlisted number is kept as well
    db.prepare(`INSERT INTO channel_opt_outs (channel, address, opted_out_at) VALUES ('voice', ?, ?)`).run(ALLOWED, '2026-11-10T09:00:00.000Z');
    expect(count(db, 'channel_opt_outs')).toBe(5);

    const cleared = clearDemoData(db, ACTOR(), { history: true });

    expect(db.prepare('SELECT channel, address FROM channel_opt_outs ORDER BY channel, address').all()).toEqual([
      { channel: 'sms', address: ALLOWED },
      { channel: 'voice', address: ALLOWED },
      { channel: 'whatsapp', address: ALLOWED },
    ]);
    expect(cleared.channel_opt_outs).toBe(2);
    // The allowlist itself is configuration
    expect(db.prepare('SELECT phone FROM demo_allowlist').pluck().all()).toEqual([ALLOWED]);
  });
});

describe('resetBlock', () => {
  const free = { running: false, night: false, history: false };
  it('the confirmation word is RESET', () => {
    expect(RESET_CONFIRM).toBe('RESET');
  });
  it('resetBlock refuses outside fictional mode, whatever else holds', () => {
    expect(resetBlock({ DATA_MODE: 'live' }, free)).toBe('not_fictional');
    expect(resetBlock({ DATA_MODE: 'live' }, { running: true, night: true, history: true })).toBe('not_fictional');
  });
  it('resetBlock refuses while the night is running', () => {
    expect(resetBlock({ DATA_MODE: 'fictional' }, { ...free, night: true })).toBe('night_running');
    expect(resetBlock({ DATA_MODE: 'fictional' }, { running: true, night: true, history: true })).toBe('night_running');
  });
  it('resetBlock refuses while the history is running', () => {
    expect(resetBlock({ DATA_MODE: 'fictional' }, { ...free, history: true })).toBe('history_running');
    expect(resetBlock({ DATA_MODE: 'fictional' }, { ...free, running: true, history: true })).toBe('history_running');
  });
  it('resetBlock refuses a second reset', () => {
    expect(resetBlock({ DATA_MODE: 'fictional' }, { ...free, running: true })).toBe('reset_running');
  });
  it('resetBlock lets a reset start when nothing holds', () => {
    expect(resetBlock({ DATA_MODE: 'fictional' }, free)).toBeNull();
  });
});
