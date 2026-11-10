import { describe, expect, it } from 'vitest';
import { drawerAfterWidthChange } from './drawer';

describe('drawerAfterWidthChange', () => {
  it('closes the drawer once the sidebar query matches, so it does not come back open on narrowing', () => {
    expect(drawerAfterWidthChange(true, true)).toBe(false);
    expect(drawerAfterWidthChange(false, true)).toBe(false);
  });

  it('leaves the drawer as it is below the sidebar width', () => {
    expect(drawerAfterWidthChange(true, false)).toBe(true);
    expect(drawerAfterWidthChange(false, false)).toBe(false);
  });
});
