import Database from 'better-sqlite3';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
    expect(migrate(db, MIGRATIONS)).toContain('003_lead_types.sql');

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
    migrate(db, MIGRATIONS);
    db.prepare(`INSERT INTO leads (source, external_id, phone, category) VALUES ('whatsapp', 'd', '+971554', 'commercial')`).run();
    expect(db.prepare(`SELECT category FROM leads WHERE external_id = 'd'`).pluck().get()).toBe('commercial');
    const indexes = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'leads' AND name NOT LIKE 'sqlite_%' ORDER BY name`).pluck().all();
    expect(indexes).toEqual(['leads_agent', 'leads_created', 'leads_phone']);
  });

  it('a type key must look like a key', () => {
    const db = oldDb();
    migrate(db, MIGRATIONS);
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
    migrate(db, MIGRATIONS);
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
    migrate(db, MIGRATIONS);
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
