import type { AuditAction } from '@contracts';

// One label per audit action; a task that adds an action adds its label here (labels.test.ts checks every one).
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  'session.sign_in': 'Signed in',
  'session.sign_in_failed': 'Sign-in refused',
  'session.sign_out': 'Signed out',
  'settings.change': 'Changed a setting',
  'staff.create': 'Added a team member',
  'staff.update': 'Edited a team member',
  'staff.deactivate': 'Deactivated a team member',
  'staff.activate': 'Reactivated a team member',
  'staff.pin_issue': 'Requested a new PIN',
};

/** The action's label; an action this build does not know yet shows as its key. */
export function actionLabel(action: string): string {
  return (AUDIT_ACTION_LABELS as Partial<Record<string, string>>)[action] ?? action;
}
