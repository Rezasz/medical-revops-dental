import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SearchGroup, SearchHit, SearchKind, SessionUser } from '../contracts.js';
import { openOperationsItem } from '../conversations/core.js';
import { insertWorkflow } from '../workflows/store.js';
import type { ReportKind } from '../dailyReports/types.js';
import { at, buildWorld, closeWorld, inboundFrom, MARIBEL, PELLMANS, TUE, type World } from './fake-world.js';
import { searchAll } from './search.js';

let w: World;
beforeEach(() => {
  at(TUE, '10:00');
  w = buildWorld();
});
afterEach(() => closeWorld(w));

const group = (groups: SearchGroup[], kind: SearchKind): SearchHit[] => groups.find((g) => g.kind === kind)?.hits ?? [];
const titles = (hits: SearchHit[]): string[] => hits.map((h) => h.title);
const audits = (action: string): number => w.db.prepare('SELECT COUNT(*) FROM audit_log WHERE action = ?').pluck().get(action) as number;
const search = (user: SessionUser, q: string, kinds?: readonly ReportKind[]): SearchGroup[] => searchAll(w.db, user, q, kinds);

// An admins-audience report kind and its workflow: FD-52's weekly summary is the first of these.
const WEEKLY: ReportKind = { key: 'weekly_test', label: 'Weekly summary', audience: 'admins', build: async () => ({ body: {}, sources: [] }), named: (_db, b) => b, pushLine: () => '' };
const addWeekly = (): void => {
  insertWorkflow(w.db, { key: WEEKLY.key, name: 'Weekly summary', description: 'The week in numbers.', pattern: 'report', kind: null, status: 'on', seeded: false, banner: null }, {}, { kind: 'system' });
};

describe('searchAll', () => {
  it('a patient search is audited as the Patients page audits its list: one patient.list for the asker, by filter and never the text', () => {
    const rows = (): { actor_kind: string; actor_id: number | null; detail: string }[] =>
      w.db.prepare("SELECT actor_kind, actor_id, detail FROM audit_log WHERE action = 'patient.list' ORDER BY id").all() as never;
    expect(rows()).toEqual([]);
    search(w.staff, 'maribel');
    expect(rows()).toEqual([{ actor_kind: 'staff', actor_id: w.staff.staff_id, detail: '{"filter":"all"}' }]);
    search(w.owner, 'joaquin');
    expect(rows().map((r) => r.actor_kind)).toEqual(['staff', 'break_glass']);
    // The text typed is never written.
    expect(JSON.stringify(rows())).not.toMatch(/maribel|joaquin/i);
  });
  it('a query too short to search patients writes no patient.list', () => {
    search(w.staff, 'm');
    expect(audits('patient.list')).toBe(0);
  });

  it('patients by name and phone digits, conversations by title, never by message text', () => {
    const groups = search(w.staff, 'maribel');
    expect(groups.map((g) => g.kind)).toEqual(['patient', 'conversation']);
    expect(group(groups, 'patient')).toEqual([{ kind: 'patient', id: MARIBEL.id, title: 'Maribel Quenby', sub: 'Next visit Thu 9:00 AM', href: '/patients/pat_a01' }]);
    expect(group(groups, 'conversation')).toEqual([
      { kind: 'conversation', id: String(w.maribel.id), title: 'Maribel Quenby', sub: 'SMS · Billing · open', href: `/inbox/${w.maribel.id}` },
    ]);

    // Four or more digits match a phone: the patient's, and a thread's address (a number the practice does not know has it as its title).
    const byPhone = search(w.staff, '555-0142');
    expect(titles(group(byPhone, 'patient'))).toEqual(['Joaquín Núñez']);
    expect(group(byPhone, 'patient')[0]?.sub).toBe('Recall due Mar 4');
    expect(titles(group(byPhone, 'conversation'))).toEqual(['Joaquín Núñez']);
    const stranger = group(search(w.staff, '0199'), 'conversation');
    expect(stranger).toEqual([{ kind: 'conversation', id: String(w.stranger.id), title: '(623) 555-0199', sub: 'SMS · Front office · open', href: `/inbox/${w.stranger.id}` }]);
    expect(group(search(w.staff, '0199'), 'patient')).toEqual([]);

    // What a patient wrote, what staff noted and what the assistant said are never searched.
    for (const text of ['zirconium', 'park', 'cleaning', 'next week', 'owes', 'Of course', 'instructions']) {
      const kinds = search(w.staff, text).map((g) => g.kind);
      expect(kinds.filter((k) => k === 'conversation' || k === 'item'), text).toEqual([]);
    }

    // An operations item is an `item`, with its check's label; a resolved thread is not in the inbox's open list.
    expect(group(search(w.staff, 'insurance'), 'item')).toEqual([
      { kind: 'item', id: String(w.item.id), title: 'Insurance not verified', sub: 'Insurance eligibility · Front office · open', href: `/inbox/${w.item.id}` },
    ]);
    expect(group(search(w.staff, 'nunnally'), 'conversation')).toEqual([]);
    expect(titles(group(search(w.staff, 'nunnally'), 'patient'))).toEqual(['Joan Nunnally']);

    // Workflows by name and description, scenarios by title.
    expect(group(search(w.staff, 'reminders'), 'workflow')).toEqual([{ kind: 'workflow', id: 'recall_1', title: 'Recall reminders', sub: 'Cadence · On', href: '/workflows/recall_1' }]);
    expect(titles(group(search(w.staff, 'cleaning is due'), 'workflow'))).toEqual(['Recall reminders']);
    expect(group(search(w.staff, 'faq'), 'scenario')).toEqual([
      { kind: 'scenario', id: 'hours', title: 'Hours, location and FAQ', sub: 'Auto · On', href: '/assistant/scenarios/hours' },
    ]);
    // Nothing typed, nothing found.
    expect(search(w.staff, '')).toEqual([]);
    expect(search(w.staff, '   ')).toEqual([]);
  });

  it("the owner's conversation search is audited as the owner's inbox list is; a staff member's is not", () => {
    expect(audits('conversation.list')).toBe(0);
    search(w.staff, 'maribel');
    search(w.admin, 'maribel');
    expect(audits('conversation.list')).toBe(0);
    search(w.owner, 'maribel');
    expect(audits('conversation.list')).toBe(1);
    // Once per ten minutes, as recordListRead has it.
    search(w.owner, 'joaquin');
    expect(audits('conversation.list')).toBe(1);
    expect(w.db.prepare("SELECT actor_kind FROM audit_log WHERE action = 'conversation.list'").pluck().get()).toBe('break_glass');
  });

  it('staff never get admin-only reports or settings', () => {
    addWeekly();
    const kinds = [WEEKLY];
    // The report's own audience field decides, not its key: staff and an unknown caller's kind see none of it.
    expect(titles(group(search(w.staff, 'weekly', kinds), 'workflow'))).toEqual([]);
    expect(titles(group(search(w.staff, 'numbers', kinds), 'workflow'))).toEqual([]);
    expect(titles(group(search(w.admin, 'weekly', kinds), 'workflow'))).toEqual(['Weekly summary']);
    expect(titles(group(search(w.owner, 'weekly', kinds), 'workflow'))).toEqual(['Weekly summary']);
    // A team report stays readable to staff: the same workflow under a team audience.
    expect(titles(group(search(w.staff, 'weekly', [{ ...WEEKLY, audience: 'team' }]), 'workflow'))).toEqual(['Weekly summary']);
    // Settings, integrations and the audit log are never searched, whoever asks.
    for (const q of ['settings', 'integration', 'audit', 'dentrix', 'api key', 'sign in']) {
      for (const user of [w.staff, w.admin, w.owner]) expect(search(user, q), `${q} as ${user.kind}`).toEqual([]);
    }
  });

  it('five a group, accents and case folded', () => {
    // Seven people share a last name; a group holds five.
    expect(PELLMANS).toHaveLength(7);
    const many = search(w.staff, 'zimmerwald');
    expect(group(many, 'patient')).toHaveLength(5);
    expect(many.every((g) => g.hits.length <= 5)).toBe(true);

    // Accents and case: "Núñez" is found by "nunez", "NUNEZ" and "núñez", and a thread by its patient's folded name.
    for (const q of ['nunez', 'NUNEZ', 'núñez', 'Joaquin', 'JOAQUÍN']) {
      const groups = search(w.staff, q);
      expect(titles(group(groups, 'patient')), q).toContain('Joaquín Núñez');
      expect(titles(group(groups, 'conversation')), q).toEqual(['Joaquín Núñez']);
    }
    // And the other way: an accented query finds an unaccented name, and a workflow or scenario by any case.
    expect(titles(group(search(w.staff, 'MARÍBEL'), 'patient'))).toEqual(['Maribel Quenby']);
    expect(titles(group(search(w.staff, 'RECALL'), 'workflow'))).toEqual(['Recall reminders']);
    for (const q of ['HÓURS', 'hóurs', 'HOURS']) expect(titles(group(search(w.staff, q), 'scenario')), q).toEqual(['Hours, location and FAQ']);
    // More than five items stop at five too, and so do threads.
    for (let i = 0; i < 7; i++) {
      openOperationsItem(w.db, { ops_type: 'exc_eligibility', ops_ref: `more:${i}`, title: `Verify plan ${i}`, payload: {}, priority: 'normal', team_key: 'front_office' }, { kind: 'system' });
    }
    expect(group(search(w.staff, 'verify plan'), 'item')).toHaveLength(5);
    for (let i = 0; i < 7; i++) inboundFrom(w.db, `+1480555017${i}`, 'Hello');
    expect(group(search(w.staff, '55501'), 'conversation')).toHaveLength(5);
    // A single character is too short for the patient group (2 or more), and a query is cut at 100 characters.
    expect(group(search(w.staff, 'z'), 'patient')).toEqual([]);
    expect(search(w.staff, 'x'.repeat(5000))).toEqual([]);
    expect(titles(group(search(w.staff, `maribel${' '.repeat(200)}`), 'patient'))).toEqual(['Maribel Quenby']);
  });
});
