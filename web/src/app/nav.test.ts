import { describe, expect, it } from 'vitest';
import { NAV_ITEMS, NAV_SECTIONS, navFor, navRoleOf } from './nav';
import { ADMIN_ROUTES, STAFF_ROUTES } from './routes';

describe('navigation', () => {
  it('each role sees only its items, grouped in section order', () => {
    const admin = navFor('admin');
    expect(admin.map((g) => g.section.id)).toEqual(['workspace', 'assistant', 'practice']);
    expect(admin.map((g) => g.items.map((i) => i.path))).toEqual([
      ['/leads', '/patients', '/reports'],
      ['/playbooks', '/playground'],
      ['/staff', '/settings', '/settings/schedule', '/audit'],
    ]);
    const staff = navFor('staff');
    expect(staff.map((g) => g.section.id)).toEqual(['workspace', 'practice']);
    expect(staff.map((g) => g.items.map((i) => i.path))).toEqual([['/my-leads', '/patients'], ['/settings']]);
    for (const role of ['admin', 'staff'] as const) {
      for (const g of navFor(role)) for (const item of g.items) expect(item.roles).toContain(role);
    }
    expect(NAV_SECTIONS.map((s) => s.id)).toEqual(['workspace', 'assistant', 'practice']);
    expect(admin.flatMap((g) => g.items).find((i) => i.path === '/leads')?.badge).toBe('inbox');
    expect(NAV_ITEMS.filter((i) => i.badge)).toHaveLength(1);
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
    // The desktop split view shows the list under the same name as its nav item.
    const inbox = NAV_ITEMS.find((i) => i.path === '/leads');
    expect(ADMIN_ROUTES.find((r) => r.pattern === '/leads/:id')?.deskTitle).toBe(inbox?.label);
  });
});
