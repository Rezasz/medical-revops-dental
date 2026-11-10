import { afterEach, describe, expect, it } from 'vitest';
import { seedAgent, tmpDb, type TmpDb } from '../../test/helpers.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { addLabel, recordInbound } from './core.js';
import { createLabel, createTeam, listLabels, listTeams, setTeamMembers, teamsOf } from './teams.js';
import { ConversationError } from './types.js';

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

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof ConversationError ? e.code : `other:${(e as Error).message}`;
  }
  return undefined;
}

describe('teams', () => {
  it('teams keep their members and leads', () => {
    const t = fresh();
    setClockForTests(() => Date.parse('2026-11-10T10:00:00.000Z'));
    const [a, b, c] = [seedAgent(t.db), seedAgent(t.db), seedAgent(t.db)];
    const front = createTeam(t.db, { key: 'front_desk', name: 'Front desk' });
    const billing = createTeam(t.db, { key: 'billing', name: 'Billing' });
    expect(front).toMatchObject({ key: 'front_desk', name: 'Front desk', created_at: '2026-11-10T10:00:00.000Z' });

    setTeamMembers(t.db, front.id, [{ staff_id: a!.id, is_lead: true }, { staff_id: b!.id }]);
    setTeamMembers(t.db, billing.id, [{ staff_id: b!.id, is_lead: true }]);
    expect(listTeams(t.db)).toEqual([
      { ...front, members: [{ staff_id: a!.id, is_lead: true }, { staff_id: b!.id, is_lead: false }] },
      { ...billing, members: [{ staff_id: b!.id, is_lead: true }] },
    ]);
    expect(teamsOf(t.db, b!.id).map((x) => x.key)).toEqual(['front_desk', 'billing']);
    expect(teamsOf(t.db, a!.id).map((x) => x.key)).toEqual(['front_desk']);
    expect(teamsOf(t.db, c!.id)).toEqual([]);

    // setting members replaces the list
    setTeamMembers(t.db, front.id, [{ staff_id: c!.id, is_lead: true }, { staff_id: c!.id }]);
    expect(listTeams(t.db)[0]?.members).toEqual([{ staff_id: c!.id, is_lead: false }]);
    expect(teamsOf(t.db, a!.id)).toEqual([]);
    setTeamMembers(t.db, front.id, []);
    expect(listTeams(t.db)[0]?.members).toEqual([]);

    expect(codeOf(() => setTeamMembers(t.db, 999, []))).toBe('unknown_team');
    expect(codeOf(() => setTeamMembers(t.db, front.id, [{ staff_id: 9999 }]))).toBe('not_staff');
    // a refused list leaves the members as they were
    setTeamMembers(t.db, billing.id, [{ staff_id: a!.id }]);
    expect(codeOf(() => setTeamMembers(t.db, billing.id, [{ staff_id: c!.id }, { staff_id: 9999 }]))).toBe('not_staff');
    expect(listTeams(t.db)[1]?.members).toEqual([{ staff_id: a!.id, is_lead: false }]);
  });

  it('team keys are unique and plain', () => {
    const t = fresh();
    createTeam(t.db, { key: 'billing', name: 'Billing' });
    expect(() => createTeam(t.db, { key: 'billing', name: 'Billing two' })).toThrow(/UNIQUE/);
    expect(codeOf(() => createTeam(t.db, { key: 'Jane Doe', name: 'x' }))).toBe('invalid_input');
    expect(listTeams(t.db)).toHaveLength(1);
  });
});

describe('labels', () => {
  it('label keys are unique and attach once', () => {
    const t = fresh();
    setClockForTests(() => Date.parse('2026-11-10T10:00:00.000Z'));
    const vip = createLabel(t.db, { key: 'vip', name: 'VIP', color: '#aa0000' });
    createLabel(t.db, { key: 'recall', name: 'Recall', color: '#00aa00' });
    expect(vip).toMatchObject({ key: 'vip', name: 'VIP', color: '#aa0000', created_at: '2026-11-10T10:00:00.000Z' });
    expect(() => createLabel(t.db, { key: 'vip', name: 'Another', color: '#000000' })).toThrow(/UNIQUE/);
    expect(codeOf(() => createLabel(t.db, { key: 'has space', name: 'x', color: '#000000' }))).toBe('invalid_input');
    expect(listLabels(t.db).map((l) => l.key)).toEqual(['vip', 'recall']);

    const id = recordInbound(t.db, { channel: 'sms', address: '+16025550142', body: 'hi' }).conversation.id;
    addLabel(t.db, id, 'vip', { kind: 'system' });
    addLabel(t.db, id, 'vip', { kind: 'system' });
    expect(t.db.prepare('SELECT COUNT(*) FROM conversation_labels WHERE conversation_id = ?').pluck().get(id)).toBe(1);
    // the database itself refuses a second attachment
    expect(() => t.db.prepare('INSERT INTO conversation_labels (conversation_id, label_id) VALUES (?, ?)').run(id, vip.id)).toThrow(/UNIQUE|PRIMARY KEY/);
  });
});
