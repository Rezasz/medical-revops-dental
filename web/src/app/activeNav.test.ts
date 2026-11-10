import { describe, expect, it } from 'vitest';
import { activeNavPath } from './activeNav';
import { navFor } from './nav';

const adminItems = navFor('admin').flatMap((g) => g.items);
const staffItems = navFor('staff').flatMap((g) => g.items);

describe('the active nav item', () => {
  it('is the one whose path is the longest match, so a nested item does not light its parent', () => {
    // Both /settings and /settings/schedule are nav items: only the nested one is current on its own page.
    expect(activeNavPath('/settings/schedule', adminItems)).toBe('/settings/schedule');
    expect(activeNavPath('/settings', adminItems)).toBe('/settings');
    // A page under /settings that has no nav item of its own still belongs to Setup & settings.
    expect(activeNavPath('/settings/other', adminItems)).toBe('/settings');
    // The real admin nav: exactly one item is current for every one of its own paths.
    for (const item of adminItems) expect(activeNavPath(item.path, adminItems), item.path).toBe(item.path);
  });

  it('keeps a detail page under its list item', () => {
    expect(activeNavPath('/leads/42', adminItems)).toBe('/leads');
    expect(activeNavPath('/my-leads/42', staffItems)).toBe('/my-leads');
  });

  it('matches whole path segments only', () => {
    expect(activeNavPath('/playground', adminItems)).toBe('/playground');
    expect(activeNavPath('/playbooks', adminItems)).toBe('/playbooks');
    // A path that merely begins with an item's characters is not under it.
    expect(activeNavPath('/playbooks-archive', [{ path: '/playbooks' }])).toBeNull();
    expect(activeNavPath('/settingsx', adminItems)).toBeNull();
  });

  it('is null when nothing matches, whatever the order of the items', () => {
    expect(activeNavPath('/nowhere', adminItems)).toBeNull();
    expect(activeNavPath('/', adminItems)).toBeNull();
    const nested = [{ path: '/settings/schedule' }, { path: '/settings' }];
    expect(activeNavPath('/settings/schedule', nested)).toBe('/settings/schedule');
    expect(activeNavPath('/settings/schedule', [...nested].reverse())).toBe('/settings/schedule');
    expect(activeNavPath('/settings', nested)).toBe('/settings');
  });
});
