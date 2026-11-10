// The one place that answers "may this user …" (spec §6.12). Checks compare exact values, so anything unexpected is
// not an admin.

import type { SessionUser } from '../contracts.js';

/** The owner, or a staff member whose role is admin. */
export function isAdmin(user: SessionUser | null): boolean {
  if (!user) return false;
  if (user.kind === 'owner') return true;
  return user.kind === 'staff' && user.role === 'admin';
}

/** The staff member's id; null for the owner and the signed-out. */
export function staffIdOf(user: SessionUser | null): number | null {
  return user?.kind === 'staff' ? user.staff_id : null;
}
