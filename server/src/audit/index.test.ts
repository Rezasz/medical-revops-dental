import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { AuditDetailError, auditActorOf, listAudit, recordAudit, type AuditInput } from './index.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
  setDemoOffsetMs(0);
});

function fresh(): TmpDb {
  tmp = tmpDb();
  return tmp;
}

const rowCount = (t: TmpDb) => t.db.prepare('SELECT COUNT(*) FROM audit_log').pluck().get() as number;
const allRows = (t: TmpDb) => t.db.prepare('SELECT * FROM audit_log ORDER BY id').all() as Record<string, unknown>[];
const SYSTEM: AuditInput['actor'] = { kind: 'system' };
const settingsChange = (detail: AuditInput['detail']): AuditInput => ({ actor: SYSTEM, action: 'settings.change', detail });

describe('recordAudit', () => {
  it('the audit log is append-only', () => {
    const t = fresh();
    recordAudit(t.db, { actor: SYSTEM, action: 'session.sign_out' });
    expect(() => t.db.prepare("UPDATE audit_log SET action = 'staff.create'").run()).toThrow('audit_log is append-only');
    expect(() => t.db.prepare('DELETE FROM audit_log').run()).toThrow('audit_log is append-only');
    expect(allRows(t)).toEqual([expect.objectContaining({ action: 'session.sign_out' })]);

    // REPLACE removes the old row without firing DELETE triggers, so it needs its own guard.
    const original = allRows(t);
    const id = original[0]!.id as number;
    expect(() =>
      t.db
        .prepare("INSERT OR REPLACE INTO audit_log (id, at, actor_kind, action, detail) VALUES (?, '2000-01-01T00:00:00.000Z', 'system', 'staff.create', '{}')")
        .run(id),
    ).toThrow('audit_log is append-only');
    expect(() =>
      t.db
        .prepare("REPLACE INTO audit_log (id, at, actor_kind, action, detail) VALUES (?, '1999-01-01T00:00:00.000Z', 'anonymous', 'staff.activate', '{}')")
        .run(id),
    ).toThrow('audit_log is append-only');
    expect(allRows(t)).toEqual(original);

    // Plain inserts still get increasing ids.
    recordAudit(t.db, { actor: SYSTEM, action: 'session.sign_out' });
    recordAudit(t.db, { actor: SYSTEM, action: 'session.sign_out' });
    const ids = allRows(t).map((r) => r.id as number);
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(id);
    expect(ids[1]!).toBeGreaterThan(ids[0]!);
    expect(ids[2]!).toBeGreaterThan(ids[1]!);

    // NEW.id reads -1 for an auto id in a BEFORE INSERT trigger, so a row at 0 or below would make the REPLACE guard
    // refuse every later insert, and the DELETE guard would keep it there.
    // Soft, so a regression also shows the lockout itself in the recordAudit below.
    for (const explicit of [0, -1]) {
      expect.soft(
        () =>
          t.db
            .prepare("INSERT INTO audit_log (id, at, actor_kind, action, detail) VALUES (?, '2026-01-01T00:00:00.000Z', 'system', 'session.sign_out', '{}')")
            .run(explicit),
        String(explicit),
      ).toThrow('CHECK constraint failed');
    }
    recordAudit(t.db, { actor: SYSTEM, action: 'session.sign_out' });
    expect(allRows(t).map((r) => r.id as number)).toEqual([...ids, ids[2]! + 1]);
  });

  it('stamps real time, not demo time', () => {
    const t = fresh();
    const T = Date.parse('2026-11-10T14:00:00.000Z');
    setClockForTests(() => T);
    setDemoOffsetMs(3 * 86_400_000);
    recordAudit(t.db, { actor: SYSTEM, action: 'session.sign_out' });
    expect(allRows(t)[0]?.at).toBe('2026-11-10T14:00:00.000Z');
  });

  it("accepts only the action's detail keys", () => {
    const t = fresh();
    recordAudit(t.db, settingsChange({ key: 'llm_model' }));
    expect(allRows(t)).toEqual([expect.objectContaining({ action: 'settings.change', detail: '{"key":"llm_model"}' })]);
    expect(() => recordAudit(t.db, settingsChange({ value: 'x' }))).toThrow(AuditDetailError);
    // An action with no detail keys takes none; a missing key is allowed.
    expect(() => recordAudit(t.db, { actor: SYSTEM, action: 'staff.create', detail: { key: 'x' } })).toThrow(AuditDetailError);
    recordAudit(t.db, { actor: SYSTEM, action: 'session.sign_in_failed', detail: { method: 'admin' } });
    // The message names the key, never the value.
    try {
      recordAudit(t.db, settingsChange({ value: 'model-secret' }));
      expect.unreachable('a bad detail key must throw');
    } catch (err) {
      expect(err).toBeInstanceOf(AuditDetailError);
      expect((err as Error).message).toContain('value');
      expect((err as Error).message).not.toContain('model-secret');
    }
  });

  it('accepts only id-like values', () => {
    const t = fresh();
    for (const bad of ['Jane Doe', '+16025550142', 'jane@example.com', 'x'.repeat(65), '', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => recordAudit(t.db, settingsChange({ key: bad })), String(bad).slice(0, 12)).toThrow(AuditDetailError);
    }
    // Objects and arrays are not detail values, whatever the type says.
    for (const bad of [{ nested: 'x' }, ['a']] as unknown as string[]) {
      expect(() => recordAudit(t.db, settingsChange({ key: bad }))).toThrow(AuditDetailError);
    }
    try {
      recordAudit(t.db, settingsChange({ key: 'Jane Doe' }));
      expect.unreachable('a bad detail value must throw');
    } catch (err) {
      expect((err as Error).message).toContain('key');
      expect((err as Error).message).not.toContain('Jane');
    }
    for (const good of ['llm_model', 42, true, null, 'x'.repeat(64)]) recordAudit(t.db, settingsChange({ key: good }));
    expect(allRows(t).map((r) => JSON.parse(String(r.detail)) as unknown)).toEqual([
      { key: 'llm_model' },
      { key: 42 },
      { key: true },
      { key: null },
      { key: 'x'.repeat(64) },
    ]);

    // Seven or more digits in a row read as a phone number, not an id: refused as a detail value and as a target id.
    const staffTarget = (id: string | number): AuditInput => ({ actor: SYSTEM, action: 'staff.create', target: { kind: 'staff', id } });
    expect(() => recordAudit(t.db, settingsChange({ key: '6025550142' }))).toThrow(AuditDetailError);
    expect(() => recordAudit(t.db, staffTarget('6025550142'))).toThrow(AuditDetailError);
    for (const entry of [settingsChange({ key: '6025550142' }), staffTarget('6025550142')]) {
      try {
        recordAudit(t.db, entry);
        expect.unreachable('a digit run must throw');
      } catch (err) {
        expect(err).toBeInstanceOf(AuditDetailError);
        expect((err as Error).message).toMatch(/key|target/);
        expect((err as Error).message).not.toContain('5550');
      }
    }
    const before = rowCount(t);
    for (const good of ['pat_00042', 'staff:12', 'llm_model']) {
      recordAudit(t.db, settingsChange({ key: good }));
      recordAudit(t.db, staffTarget(good));
    }
    // Numbers are ids from the database, however long they grow: the digit-run rule is for strings only.
    recordAudit(t.db, settingsChange({ key: 12_345_678 }));
    recordAudit(t.db, staffTarget(12_345_678));
    expect(rowCount(t)).toBe(before + 8);
  });

  it('a rejected entry writes nothing', () => {
    const t = fresh();
    expect(() => recordAudit(t.db, settingsChange({ key: 'Jane Doe' }))).toThrow(AuditDetailError);
    expect(() => recordAudit(t.db, settingsChange({ value: 'x' }))).toThrow(AuditDetailError);
    // A target that is not id-like is refused the same way.
    expect(() =>
      recordAudit(t.db, { actor: SYSTEM, action: 'staff.create', target: { kind: 'staff', id: 'Jane Doe' } }),
    ).toThrow(AuditDetailError);
    expect(rowCount(t)).toBe(0);
  });
});

describe('auditActorOf', () => {
  it('the owner is break-glass, staff of either role are staff with their id, nobody is anonymous', () => {
    expect(auditActorOf({ kind: 'owner' })).toEqual({ kind: 'break_glass', id: null });
    expect(auditActorOf({ kind: 'staff', staff_id: 7, role: 'staff' })).toEqual({ kind: 'staff', id: 7 });
    expect(auditActorOf({ kind: 'staff', staff_id: 8, role: 'admin' })).toEqual({ kind: 'staff', id: 8 });
    expect(auditActorOf(null)).toEqual({ kind: 'anonymous', id: null });
  });
});

describe('listAudit', () => {
  it('names actors, newest first, and pages by id', () => {
    const t = fresh();
    const staff = seedAgent(t.db, { first_name: 'Morrow', last_name: 'Quill' });
    recordAudit(t.db, { actor: { kind: 'staff', id: staff.id }, action: 'session.sign_in', target: { kind: 'staff', id: staff.id }, detail: { method: 'pin' } });
    recordAudit(t.db, { actor: { kind: 'break_glass' }, action: 'session.sign_in', detail: { method: 'admin' } });
    recordAudit(t.db, { actor: { kind: 'system' }, action: 'session.sign_out' });
    recordAudit(t.db, { actor: { kind: 'assistant' }, action: 'session.sign_out' });
    recordAudit(t.db, { actor: { kind: 'anonymous' }, action: 'session.sign_in_failed', detail: { method: 'admin', reason: 'bad_credentials' } });
    const page = listAudit(t.db, { limit: 10 });
    expect(page.next_before).toBeNull();
    expect(page.entries.map((e) => [e.actor_kind, e.actor_name])).toEqual([
      ['anonymous', null],
      ['assistant', 'Assistant'],
      ['system', 'System'],
      ['break_glass', 'Owner (break-glass)'],
      ['staff', 'Morrow Quill'],
    ]);
    expect(page.entries[4]).toMatchObject({ actor_id: staff.id, target_kind: 'staff', target_id: String(staff.id), detail: { method: 'pin' } });
    const first = listAudit(t.db, { limit: 2 });
    expect(first.entries).toHaveLength(2);
    expect(first.next_before).toBe(first.entries[1]!.id);
    const rest = listAudit(t.db, { limit: 10, before: first.next_before! });
    expect(rest.entries.map((e) => e.actor_kind)).toEqual(['system', 'break_glass', 'staff']);
    expect(listAudit(t.db, { limit: 10, actorId: staff.id }).entries).toHaveLength(1);
    expect(listAudit(t.db, { limit: 10, targetKind: 'staff', targetId: String(staff.id) }).entries).toHaveLength(1);
    expect(listAudit(t.db, { limit: 10, action: 'session.sign_out' }).entries).toHaveLength(2);
  });
});
