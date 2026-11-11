import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate, openDb } from './index.js';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

/** A migrations folder holding only the files before `name`, to build a database as it was then. */
function upTo(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'ld-mig-'));
  dirs.push(dir);
  for (const f of readdirSync(MIGRATIONS).filter((f) => f < name)) copyFileSync(join(MIGRATIONS, f), join(dir, f));
  return dir;
}

function oldDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db, upTo('003'));
  const pb = db.prepare(
    `INSERT INTO playbooks (category, system_prompt, fields, opening_message, handover_message_to_lead, agent_message_template)
     VALUES (?, ?, '[{"key":"budget_aed","label":"Budget","required":true}]', 'hi', 'bye', 'agent')`,
  );
  for (const c of ['offplan', 'secondary', 'rental']) pb.run(c, `PROMPT-${c}`);
  db.prepare(`INSERT INTO agents (first_name, last_name, whatsapp, categories) VALUES ('Sara', 'K', '+971500000001', '["rental"]')`).run();
  const lead = db.prepare(
    `INSERT INTO leads (source, external_id, phone, name, category, status, agent_id, collected) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  lead.run('whatsapp', 'a', '+971551', 'Omar', 'offplan', 'chatting', null, '{"budget_aed":"2m"}');
  lead.run('bayut', 'b', '+971552', 'Layla', 'rental', 'handed_over', 1, '{}');
  lead.run('whatsapp', 'c', '+971553', null, null, 'new', null, '{}');
  db.prepare(`INSERT INTO messages (lead_id, direction, author, text) VALUES (1, 'in', 'lead', 'hello')`).run();
  db.prepare(`INSERT INTO lead_events (lead_id, type, to_status, actor) VALUES (2, 'status', 'handed_over', 'admin')`).run();
  return db;
}

describe('migration 003: lead types', () => {
  it('keeps every lead, message and event, and the three playbooks become built-in types with labels', () => {
    const db = oldDb();
    const leadsBefore = db.prepare('SELECT id, source, external_id, phone, name, category, status, agent_id, collected FROM leads ORDER BY id').all();
    expect(migrate(db, upTo('015'))).toContain('003_lead_types.sql');

    expect(db.prepare('SELECT id, source, external_id, phone, name, category, status, agent_id, collected FROM leads ORDER BY id').all()).toEqual(leadsBefore);
    expect(db.prepare('SELECT lead_id, text FROM messages').all()).toEqual([{ lead_id: 1, text: 'hello' }]);
    expect(db.prepare('SELECT lead_id, to_status FROM lead_events').all()).toEqual([{ lead_id: 2, to_status: 'handed_over' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    expect(
      db.prepare('SELECT category, label, active, built_in, sort_order, system_prompt FROM playbooks ORDER BY sort_order').all(),
    ).toEqual([
      { category: 'offplan', label: 'Off-plan', active: 1, built_in: 1, sort_order: 1, system_prompt: 'PROMPT-offplan' },
      { category: 'secondary', label: 'Secondary', active: 1, built_in: 1, sort_order: 2, system_prompt: 'PROMPT-secondary' },
      { category: 'rental', label: 'Rental', active: 1, built_in: 1, sort_order: 3, system_prompt: 'PROMPT-rental' },
    ]);
    const whenToUse = db.prepare('SELECT when_to_use FROM playbooks').pluck().all() as string[];
    expect(whenToUse.every((w) => w.length > 20)).toBe(true);
  });

  it('a lead may now have a new type, and the leads indexes survive', () => {
    const db = oldDb();
    migrate(db, upTo('015'));
    db.prepare(`INSERT INTO leads (source, external_id, phone, category) VALUES ('whatsapp', 'd', '+971554', 'commercial')`).run();
    expect(db.prepare(`SELECT category FROM leads WHERE external_id = 'd'`).pluck().get()).toBe('commercial');
    const indexes = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'leads' AND name NOT LIKE 'sqlite_%' ORDER BY name`).pluck().all();
    expect(indexes).toEqual(['leads_agent', 'leads_created', 'leads_phone']);
  });

  it('a type key must look like a key', () => {
    const db = oldDb();
    migrate(db, upTo('015'));
    const add = (key: string) =>
      db
        .prepare(
          `INSERT INTO playbooks (category, label, system_prompt, opening_message, handover_message_to_lead, agent_message_template)
           VALUES (?, 'X', 'p', 'o', 'h', 'a')`,
        )
        .run(key);
    expect(() => add('commercial_2')).not.toThrow();
    for (const bad of ['Commercial', '2nd', 'a', 'has space', 'x'.repeat(31), "o'neil"]) {
      expect(() => add(bad), bad).toThrow(/CHECK/);
    }
  });

  it('a fresh database gets the same schema', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db, upTo('015'));
    const cols = (db.prepare('PRAGMA table_info(playbooks)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['category', 'label', 'when_to_use', 'active', 'built_in', 'sort_order']));
  });
});

describe('migration 004: demo leads', () => {
  function db003() {
    const db = oldDb();
    migrate(db, upTo('004'));
    return db;
  }

  it('existing leads are not demo, and their events stay append-only', () => {
    const db = db003();
    expect(migrate(db, upTo('005'))).toEqual(['004_demo_leads.sql']);
    expect(db.prepare('SELECT demo FROM leads ORDER BY id').pluck().all()).toEqual([0, 0, 0]);
    expect(() => db.prepare('DELETE FROM lead_events WHERE lead_id = 2').run()).toThrow(/append-only/);
    expect(() => db.prepare('UPDATE lead_events SET actor = ? WHERE lead_id = 2').run('ai')).toThrow(/append-only/);
    expect(db.prepare('SELECT COUNT(*) FROM lead_events').pluck().get()).toBe(1);
  });

  it("a demo lead's events, messages and row can be deleted; demo must be 0 or 1", () => {
    const db = db003();
    migrate(db, upTo('015'));
    const id = Number(
      db.prepare(`INSERT INTO leads (source, external_id, phone, demo) VALUES ('bayut', 'demo-1', '+971500000101', 1)`).run().lastInsertRowid,
    );
    db.prepare(`INSERT INTO lead_events (lead_id, type, to_status, actor) VALUES (?, 'created', 'new', 'system')`).run(id);
    db.prepare(`INSERT INTO messages (lead_id, direction, author, text) VALUES (?, 'in', 'lead', 'hi')`).run(id);
    db.prepare('DELETE FROM messages WHERE lead_id = ?').run(id);
    expect(db.prepare('DELETE FROM lead_events WHERE lead_id = ?').run(id).changes).toBe(1);
    expect(db.prepare('DELETE FROM leads WHERE id = ?').run(id).changes).toBe(1);
    // The real lead's event is untouched.
    expect(db.prepare('SELECT lead_id FROM lead_events').pluck().all()).toEqual([2]);
    expect(() => db.prepare(`INSERT INTO leads (source, external_id, phone, demo) VALUES ('bayut', 'x', '+971500000102', 2)`).run()).toThrow(/CHECK/);
  });
});

describe('migration 005: demo agents', () => {
  it('existing agents are not demo, keep their data, and demo must be 0 or 1', () => {
    const db = oldDb();
    migrate(db, upTo('005'));
    db.prepare(`INSERT INTO agents (first_name, last_name, whatsapp, categories) VALUES ('Sara', 'Ali', '+971501111111', '["offplan"]')`).run();
    expect(migrate(db, upTo('006'))).toEqual(['005_demo_agents.sql']);
    expect(db.prepare(`SELECT first_name, whatsapp, categories, active, demo FROM agents WHERE whatsapp = '+971501111111'`).all()).toEqual([
      { first_name: 'Sara', whatsapp: '+971501111111', categories: '["offplan"]', active: 1, demo: 0 },
    ]);
    expect(db.prepare('SELECT DISTINCT demo FROM agents').pluck().all()).toEqual([0]);
    expect(() => db.prepare(`INSERT INTO agents (first_name, last_name, whatsapp, demo) VALUES ('X', 'Y', '+971502222222', 2)`).run()).toThrow(/CHECK/);
  });
});

describe('migration 006: portal inbox', () => {
  it('006 drops portal_inbox', () => {
    const before = oldDb();
    migrate(before, upTo('006'));
    expect(before.prepare("SELECT name FROM sqlite_master WHERE name = 'portal_inbox'").all()).toHaveLength(1);

    const db = openDb(':memory:');
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'portal_inbox'").all()).toEqual([]);
    expect(db.prepare('SELECT name FROM schema_migrations').pluck().all()).toContain('006_drop_portal_inbox.sql');
  });
});

describe('migration 013: inbound drops', () => {
  it('013 keeps no number or content for a dropped message', () => {
    const db = openDb(':memory:');
    const columns = db.prepare("SELECT name FROM pragma_table_info('inbound_drops') ORDER BY cid").pluck().all();
    expect(columns).toEqual(['day', 'channel', 'reason', 'count']);
    expect(db.prepare('SELECT name FROM schema_migrations').pluck().all()).toContain('013_inbound_drops.sql');
    // A row is only ever written for a drop: a count is at least one.
    const zero = db.prepare("INSERT INTO inbound_drops (day, channel, reason, count) VALUES ('2026-11-10', 'whatsapp', 'not_allowlisted', 0)");
    expect(() => zero.run()).toThrow(/CHECK constraint failed/);
  });
});

describe('migration 015: the leads core goes', () => {
  const LEADS_CORE = ['lead_events', 'leads', 'messages', 'playbooks'];
  // Lead-only settings keys 015 deletes; every other key stays.
  const LEAD_ONLY_KEYS = ['auto_assign_round_robin'];
  const FILE = join(MIGRATIONS, '015_drop_leads.sql');
  const names = (db: Database.Database, type: 'table' | 'index' | 'trigger'): string[] =>
    db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all(type) as string[];
  const rowsOf = (db: Database.Database, table: string): unknown[] =>
    table === 'settings'
      ? db.prepare(`SELECT * FROM settings WHERE key NOT IN (${LEAD_ONLY_KEYS.map(() => '?').join(', ')}) ORDER BY key`).all(...LEAD_ONLY_KEYS)
      : db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all();

  /** A database as main left it before 015, with the leads core in use beside staff, sessions, settings and push. */
  function before015(): Database.Database {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrate(db, upTo('015'));
    const staff = Number(
      db
        .prepare(
          `INSERT INTO agents (first_name, last_name, email, whatsapp, role, title)
           VALUES ('Quill', 'Ferro', 'quill@example.com', '+16025550141', 'admin', 'Office manager')`,
        )
        .run().lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO playbooks (category, label, system_prompt, opening_message, handover_message_to_lead, agent_message_template)
       VALUES ('general', 'General', 'p', 'o', 'h', 'a')`,
    ).run();
    const lead = Number(
      db
        .prepare(
          `INSERT INTO leads (source, external_id, phone, name, category, status, agent_id)
           VALUES ('whatsapp', 'w-1', '+16025550142', 'Brio Tamsin', 'general', 'handed_over', ?)`,
        )
        .run(staff).lastInsertRowid,
    );
    db.prepare(`INSERT INTO messages (lead_id, direction, author, agent_id, text) VALUES (?, 'in', 'lead', NULL, 'hello')`).run(lead);
    db.prepare(`INSERT INTO lead_events (lead_id, type, to_status, agent_id, actor) VALUES (?, 'assigned', 'handed_over', ?, 'admin')`).run(lead, staff);
    db.prepare(`INSERT INTO sessions (id, role, agent_id, expires_at) VALUES ('sess-1', 'agent', ?, '2026-12-01T00:00:00.000Z')`).run(staff);
    db.prepare(`INSERT INTO sessions (id, role, agent_id, expires_at) VALUES ('sess-2', 'admin', NULL, '2026-12-01T00:00:00.000Z')`).run();
    db.prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, role, agent_id) VALUES ('https://fcm.googleapis.com/fcm/send/q', 'p256', 'auth', 'agent', ?)`,
    ).run(staff);
    db.prepare(`INSERT INTO wa_sessions (owner, status, linked_number) VALUES ('business', 'linked', '+16025550100')`).run();
    const setting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
    setting.run('llm_provider', '"openai"');
    setting.run('ignore_numbers', '["+16025550143"]');
    setting.run('auto_assign_round_robin', 'true');
    setting.run('vapid_keys', '{"publicKey":"pub","privateKey":"priv"}');
    return db;
  }

  it('015 drops the leads core and keeps staff, sessions, settings, WhatsApp sessions and push subscriptions', () => {
    const db = before015();
    const tablesBefore = names(db, 'table');
    expect(tablesBefore).toEqual(expect.arrayContaining(LEADS_CORE));
    const kept = tablesBefore.filter((t) => !LEADS_CORE.includes(t));
    // The rule names these; every table from 007 on is kept too, so the whole remainder is compared row by row.
    expect(kept).toEqual(expect.arrayContaining(['agents', 'sessions', 'settings', 'wa_sessions', 'push_subscriptions', 'schema_migrations']));
    const keptRows = Object.fromEntries(kept.filter((t) => t !== 'schema_migrations').map((t) => [t, rowsOf(db, t)]));
    expect(keptRows.agents).toHaveLength(1);
    expect(keptRows.sessions).toHaveLength(2);
    expect(keptRows.push_subscriptions).toHaveLength(1);
    expect(keptRows.wa_sessions).toHaveLength(1);

    // Up to 015 only: a later migration's new tables are not 015's to keep.
    expect(migrate(db, upTo('016'))).toContain('015_drop_leads.sql');

    const tablesAfter = names(db, 'table');
    for (const t of LEADS_CORE) expect(tablesAfter, t).not.toContain(t);
    expect(tablesAfter).toEqual(kept);
    for (const t of kept.filter((t) => t !== 'schema_migrations')) expect(rowsOf(db, t), t).toEqual(keptRows[t]);
    // Only the lead-only key went: 011's send-gate keys and the rest stay with their values.
    expect(db.prepare('SELECT key FROM settings ORDER BY key').pluck().all()).toEqual([
      'ignore_numbers',
      'llm_provider',
      'outreach_batch_caps',
      'outreach_paused',
      'vapid_keys',
    ]);
    // Their indexes and triggers went with them.
    expect(names(db, 'trigger').filter((n) => n.startsWith('lead_events'))).toEqual([]);
    expect(names(db, 'index').filter((n) => /^(leads|messages|lead_events)_/.test(n))).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    // No kept table points at a dropped one.
    for (const t of tablesAfter) {
      const targets = db.prepare('SELECT "table" FROM pragma_foreign_key_list(?)').pluck().all(t) as string[];
      expect(targets.filter((x) => LEADS_CORE.includes(x)), t).toEqual([]);
    }
  });

  it("015 drops lead_events's append-only triggers before any table", () => {
    expect(existsSync(FILE)).toBe(true);
    // SQLite drops a table's triggers with it and its implicit delete fires none, so the order is checked on the text.
    const statements = readFileSync(FILE, 'utf8')
      .replace(/--.*$/gm, '')
      .split(';')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const firstTableDrop = statements.findIndex((s) => /^DROP TABLE/i.test(s));
    expect(firstTableDrop).toBeGreaterThan(-1);
    for (const trigger of ['lead_events_no_update', 'lead_events_no_delete']) {
      const at = statements.findIndex((s) => new RegExp(`^DROP TRIGGER (IF EXISTS )?${trigger}$`, 'i').test(s));
      expect(at, trigger).toBeGreaterThan(-1);
      expect(at, trigger).toBeLessThan(firstTableDrop);
    }
  });

  it('015 runs on a fresh database', () => {
    const db = openDb(':memory:');
    expect(db.prepare('SELECT name FROM schema_migrations').pluck().all()).toContain('015_drop_leads.sql');
    const tables = names(db, 'table');
    for (const t of LEADS_CORE) expect(tables, t).not.toContain(t);
    expect(tables).toEqual(expect.arrayContaining(['agents', 'sessions', 'settings', 'wa_sessions', 'push_subscriptions', 'conversations', 'inbound_drops']));
    expect(names(db, 'trigger').filter((n) => n.startsWith('lead_events'))).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('the migration runner', () => {
  it('a migration that fails part-way leaves the schema, every row and schema_migrations as they were', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ld-mig-'));
    dirs.push(dir);
    writeFileSync(join(dir, '001_kept.sql'), "CREATE TABLE kept (id INTEGER PRIMARY KEY, v TEXT NOT NULL);\nINSERT INTO kept (v) VALUES ('one');\n");
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    expect(migrate(db, dir)).toEqual(['001_kept.sql']);

    const schema = () => db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all();
    const rows = () => db.prepare('SELECT id, v FROM kept ORDER BY id').all();
    const applied = () => db.prepare('SELECT name FROM schema_migrations ORDER BY name').pluck().all();
    const before = { schema: schema(), rows: rows(), applied: applied() };

    // Its first statements succeed; the last names a table that does not exist.
    writeFileSync(
      join(dir, '002_fails.sql'),
      "CREATE TABLE half (id INTEGER PRIMARY KEY);\nINSERT INTO half (id) VALUES (1);\nINSERT INTO kept (v) VALUES ('two');\nUPDATE kept SET v = 'changed' WHERE id = 1;\nINSERT INTO no_such_table (id) VALUES (1);\n",
    );
    expect(() => migrate(db, dir)).toThrow(/no_such_table/);

    expect(schema()).toEqual(before.schema);
    expect(rows()).toEqual(before.rows);
    expect(applied()).toEqual(before.applied);
  });
});
