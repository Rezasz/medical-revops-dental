import { describe, expect, it } from 'vitest';
import { NAV_ITEMS, NAV_SECTIONS, navFor, navRoleOf } from './nav';
import { ADMIN_ROUTES, STAFF_ROUTES } from './routes';

// One line per nav item, in nav order. This file is union-merged (.gitattributes): tasks that each add an item keep
// both lines, and a merge that orders them unlike nav.ts fails here.
const ADMIN_NAV = [
  'workspace /today',
  'workspace /inbox',
  'workspace /calls',
  'workspace /workflows',
  'workspace /patients',
  'workspace /reports',
  'workspace /assistant',
  'growth /website',
  'growth /reputation',
  'growth /content',
  'growth /campaigns',
  'assistant /assistant/setup',
  'assistant /assistant/scenarios',
  'assistant /assistant/knowledge',
  'assistant /assistant/guardrails',
  'assistant /playground',
  'assistant /assistant/tests',
  'practice /setup',
  'practice /staff',
  'practice /settings',
  'practice /settings/schedule',
  'practice /settings/inbox',
  'practice /audit',
  'practice /settings/integrations',
  'practice /help',
];
const STAFF_NAV = [
  'workspace /today',
  'workspace /inbox',
  'workspace /calls',
  'workspace /workflows',
  'workspace /patients',
  'workspace /reports',
  'workspace /assistant',
  'growth /website',
  'growth /reputation',
  'growth /content',
  'growth /campaigns',
  'assistant /assistant/setup',
  'assistant /assistant/scenarios',
  'assistant /assistant/knowledge',
  'assistant /assistant/guardrails',
  'assistant /playground',
  'assistant /assistant/tests',
  'practice /settings',
  'practice /help',
];

describe('navigation', () => {
  it('each role sees only its items, grouped in section order', () => {
    const admin = navFor('admin');
    expect(admin.map((g) => g.section.id)).toEqual(['workspace', 'growth', 'assistant', 'practice']);
    expect(admin.flatMap((g) => g.items.map((i) => `${g.section.id} ${i.path}`))).toEqual(ADMIN_NAV);
    const staff = navFor('staff');
    expect(staff.map((g) => g.section.id)).toEqual(['workspace', 'growth', 'assistant', 'practice']);
    expect(staff.flatMap((g) => g.items.map((i) => `${g.section.id} ${i.path}`))).toEqual(STAFF_NAV);
    for (const role of ['admin', 'staff'] as const) {
      for (const g of navFor(role)) for (const item of g.items) expect(item.roles).toContain(role);
    }
    expect(NAV_SECTIONS.map((s) => s.id)).toEqual(['workspace', 'growth', 'assistant', 'practice']);
    // Today leads Workspace for both roles; the Inbox is the one item that carries the waiting count.
    for (const role of ['admin', 'staff'] as const) expect(navFor(role)[0]?.items[0]?.path, role).toBe('/today');
    expect(NAV_ITEMS.filter((i) => i.badge).map((i) => i.path)).toEqual(['/inbox']);
    for (const gone of ['/leads', '/my-leads', '/playbooks']) {
      expect(NAV_ITEMS.map((i) => i.path), gone).not.toContain(gone);
    }
  });

  it('Calls shows for admins and staff', () => {
    for (const role of ['admin', 'staff'] as const) {
      const item = navFor(role).flatMap((g) => g.items).find((i) => i.path === '/calls');
      expect(item?.label, role).toBe('Calls');
      expect(item?.section, role).toBe('workspace');
      expect(item?.roles, role).toEqual(['admin', 'staff']);
    }
    // The phone's Calls is the same page, so one route per role.
    expect(ADMIN_ROUTES.filter((r) => r.pattern === '/calls')).toHaveLength(1);
    expect(STAFF_ROUTES.filter((r) => r.pattern === '/calls')).toHaveLength(1);
  });

  it('every nav path has a route for that role', () => {
    const patterns = { admin: ADMIN_ROUTES.map((r) => r.pattern), staff: STAFF_ROUTES.map((r) => r.pattern) };
    for (const role of ['admin', 'staff'] as const) {
      for (const g of navFor(role)) for (const item of g.items) expect(patterns[role], `${role} ${item.path}`).toContain(item.path);
    }
  });

  it('the owner and staff admins get the admin nav; staff get theirs', () => {
    expect(navRoleOf({ kind: 'owner' })).toBe('admin');
    expect(navRoleOf({ kind: 'staff', staff_id: 3, role: 'admin' })).toBe('admin');
    expect(navRoleOf({ kind: 'staff', staff_id: 4, role: 'staff' })).toBe('staff');
    // The Team page keeps its name.
    expect(ADMIN_ROUTES.find((r) => r.pattern === '/staff')?.title).toBe('Team');
  });

  it('each page title is the label its nav item carries', () => {
    const routes = { admin: ADMIN_ROUTES, staff: STAFF_ROUTES };
    for (const role of ['admin', 'staff'] as const) {
      for (const g of navFor(role)) {
        for (const item of g.items) {
          expect(routes[role].find((r) => r.pattern === item.path)?.title, `${role} ${item.path}`).toBe(item.label);
        }
      }
    }
  });
});
