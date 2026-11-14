import { describe, expect, it } from 'vitest';
import { navFor, type NavItem } from './nav';
import { BAR_ITEMS, DESK_ONLY_WHAT, PHONE_TREATMENT, barVisible, moreSections } from './phone';
import { ADMIN_ROUTES, STAFF_ROUTES, type RouteDef } from './routes';

const route = (pattern: string, back?: string): RouteDef => ({ pattern, title: 'T', ...(back ? { back } : {}), render: () => null });
const real = (pattern: string): RouteDef => {
  const r = ADMIN_ROUTES.find((x) => x.pattern === pattern);
  if (!r) throw new Error(`no route ${pattern}`);
  return r;
};
// The nav's own icon stands in: moreSections only reads path, label and section.
const item = (path: string, section: NavItem['section'], label = path): NavItem => ({ path, label, section, roles: ['admin', 'staff'], icon: navFor('admin')[0]!.items[0]!.icon });

describe('phone treatments', () => {
  it('every route pattern has a phone treatment', () => {
    const patterns = [...new Set([...ADMIN_ROUTES, ...STAFF_ROUTES].map((r) => r.pattern))];
    expect(patterns.length).toBeGreaterThan(20);
    expect(patterns.filter((p) => !(p in PHONE_TREATMENT))).toEqual([]);
    // The three values, and nothing else, so a typo in a line cannot pass as a treatment.
    expect(patterns.filter((p) => !['full', 'review', 'desk_only'].includes(PHONE_TREATMENT[p] ?? ''))).toEqual([]);
  });

  it('each desk-only pattern says what it is, for "Edit {what} on a computer"', () => {
    const deskOnly = Object.entries(PHONE_TREATMENT).filter(([, t]) => t === 'desk_only').map(([p]) => p).sort();
    expect(deskOnly).toEqual(['/assistant/scenarios/:key', '/settings/inbox', '/settings/integrations', '/setup']);
    expect(deskOnly.filter((p) => !DESK_ONLY_WHAT[p])).toEqual([]);
  });

  it('barVisible hides on back routes, open sheets and typing', () => {
    const open = { sheetOpen: false, typing: false };
    expect(barVisible({ route: route('/today'), ...open })).toBe(true);
    expect(barVisible({ route: null, ...open })).toBe(true);
    // A record or an article has the top bar's back arrow instead.
    expect(barVisible({ route: route('/patients/:id', '/patients'), ...open })).toBe(false);
    expect(barVisible({ route: route('/today'), sheetOpen: true, typing: false })).toBe(false);
    expect(barVisible({ route: route('/today'), sheetOpen: false, typing: true })).toBe(false);
    // The thread draws its own back bar below 768px, and its route has no `back` (decision 5).
    const thread = real('/inbox/:id');
    expect(thread.back).toBeUndefined();
    expect(barVisible({ route: thread, ...open })).toBe(false);
    expect(barVisible({ route: real('/inbox'), ...open })).toBe(true);
  });

  it('More lists nav minus bar items and desk_only, Settings and Help last', () => {
    const nav: NavItem[] = [
      item('/today', 'workspace'),
      item('/inbox', 'workspace'),
      item('/calls', 'workspace'),
      item('/assistant', 'workspace'),
      item('/patients', 'workspace'),
      item('/website', 'growth'),
      item('/assistant/scenarios', 'assistant'),
      item('/settings/inbox', 'practice'),
      item('/help', 'practice'),
      item('/staff', 'practice'),
      item('/settings', 'practice'),
      item('/settings/integrations', 'practice'),
      item('/audit', 'practice'),
    ];
    const got = moreSections(nav);
    expect(got.map((s) => [s.id, s.label])).toEqual([
      ['workspace', 'Workspace'],
      ['growth', 'Growth'],
      ['assistant', 'AI assistant'],
      ['practice', 'Practice'],
    ]);
    expect(got.map((s) => s.items.map((i) => i.path))).toEqual([
      ['/patients'],
      ['/website'],
      ['/assistant/scenarios'],
      ['/staff', '/audit', '/settings', '/help'],
    ]);
    // A section left with nothing is dropped, not drawn empty.
    expect(moreSections([item('/today', 'workspace'), item('/settings/inbox', 'practice')])).toEqual([]);
    // The real nav, both roles: no bar item and no desk-only page, and Settings is the last item before Help or the end.
    for (const role of ['admin', 'staff'] as const) {
      const paths = moreSections(navFor(role).flatMap((g) => g.items)).flatMap((s) => s.items.map((i) => i.path));
      expect(paths).not.toContain('/today');
      expect(paths).not.toContain('/settings/inbox');
      expect(paths.slice(-2)).toEqual(['/settings', '/help']);
    }
  });

  it('the bar is the same five for both roles', () => {
    expect(BAR_ITEMS.map((b) => b.path)).toEqual(['/today', '/inbox', '/assistant', '/calls', '/more']);
    expect(BAR_ITEMS.map((b) => b.label)).toEqual(['Today', 'Inbox', 'Assistant', 'Calls', 'More']);
    expect(BAR_ITEMS.filter((b) => b.centre).map((b) => b.path)).toEqual(['/assistant']);
    expect(BAR_ITEMS.filter((b) => b.badge).map((b) => [b.path, b.badge])).toEqual([['/inbox', 'inbox']]);
    // Both roles' navs carry the four nav-backed items, so neither role is missing one. (/more is a route, not a nav item.)
    for (const role of ['admin', 'staff'] as const) {
      const paths = navFor(role).flatMap((g) => g.items.map((i) => i.path));
      for (const p of ['/today', '/inbox', '/assistant', '/calls']) expect(paths).toContain(p);
      expect(paths).not.toContain('/more');
    }
    // The fifth is a route both roles have, and every bar item resolves to a route of its own, in both lists.
    for (const list of [ADMIN_ROUTES, STAFF_ROUTES]) {
      const patterns = list.map((r) => r.pattern);
      for (const b of BAR_ITEMS) expect(patterns, b.path).toContain(b.path);
    }
    // More is a top-level page: it shows the bar and the top bar has no back arrow.
    const more = real('/more');
    expect(more.back).toBeUndefined();
    expect(barVisible({ route: more, sheetOpen: false, typing: false })).toBe(true);
    expect(PHONE_TREATMENT['/more']).toBe('full');
  });
});
