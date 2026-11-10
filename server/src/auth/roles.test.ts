import { describe, expect, it } from 'vitest';
import type { SessionUser } from '../contracts.js';
import { isAdmin, staffIdOf } from './roles.js';

describe('roles', () => {
  it('owner and staff admins are admins; staff are not; the signed-out are nobody', () => {
    const owner: SessionUser = { kind: 'owner' };
    const admin: SessionUser = { kind: 'staff', staff_id: 4, role: 'admin' };
    const staff: SessionUser = { kind: 'staff', staff_id: 5, role: 'staff' };

    expect(isAdmin(owner)).toBe(true);
    expect(isAdmin(admin)).toBe(true);
    expect(isAdmin(staff)).toBe(false);
    expect(isAdmin(null)).toBe(false);
    // Anything but the exact role value is not an admin: the check fails closed.
    expect(isAdmin({ kind: 'staff', staff_id: 6, role: 'Admin' } as unknown as SessionUser)).toBe(false);
    expect(isAdmin({ kind: 'admin' } as unknown as SessionUser)).toBe(false);

    expect(staffIdOf(owner)).toBeNull();
    expect(staffIdOf(admin)).toBe(4);
    expect(staffIdOf(staff)).toBe(5);
    expect(staffIdOf(null)).toBeNull();
  });
});
