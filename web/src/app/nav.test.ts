import { describe, expect, it } from 'vitest';
import { NAV_ITEMS, NAV_SECTIONS, navFor, navRoleOf } from './nav';
import { ADMIN_ROUTES, STAFF_ROUTES } from './routes';

describe('navigation', () => {
  it('each role sees only its items, grouped in section order', () => {
    const admin = navFor('admin');
    // The Growth section has no items until later tasks add theirs, so it is left out.
    expect(admin.map((g) => g.section.id)).toEqual(['workspace', 'assistant', 'practice']);
    expect(admin.map((g) => g.items.map((i) => i.path))).toEqual([['/today', '/inbox', '/patients'], ['/playground', '/assistant/tests'], ['/staff', '/settings', '/settings/schedule', '/audit']]);
    const staff = navFor('staff');
    expect(staff.map((g) => g.section.id)).toEqual(['workspace', 'assistant', 'practice']);
    expect(staff.map((g) => g.items.map((i) => i.path))).toEqual([['/today', '/inbox', '/patients'], ['/playground', '/assistant/tests'], ['/settings']]);
    for (const role of ['admin', 'staff'] as const) {
      for (const g of navFor(role)) for (const item of g.items) expect(item.roles).toContain(role);
    }
    expect(NAV_SECTIONS.map((s) => s.id)).toEqual(['workspace', 'growth', 'assistant', 'practice']);
    // Today leads Workspace for both roles; the Inbox is the one item that carries the waiting count.
    for (const role of ['admin', 'staff'] as const) expect(navFor(role)[0]?.items[0]?.path, role).toBe('/today');
    expect(NAV_ITEMS.filter((i) => i.badge).map((i) => i.path)).toEqual(['/inbox']);
    for (const gone of ['/leads', '/my-leads', '/reports', '/playbooks']) {
      expect(NAV_ITEMS.map((i) => i.path), gone).not.toContain(gone);
    }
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
