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
  'staff.password_issue': 'Issued a temporary password',
  'session.password_change': 'Changed their password',
  'session.password_change_failed': 'Password change refused',
  'integration.create': 'Added an integration',
  'integration.update': 'Edited an integration',
  'integration.secret_set': 'Set a secret',
  'integration.secret_clear': 'Cleared a secret',
  'integration.enable': 'Turned on an integration',
  'integration.disable': 'Turned off an integration',
  'integration.test': 'Tested an integration',
  'team.create': 'Added a team',
  'team.update': 'Edited a team',
  'team.members': 'Changed a team\'s members',
  'team.delete': 'Deleted a team',
  'label.create': 'Added a label',
  'label.update': 'Edited a label',
  'label.delete': 'Deleted a label',
  'promise_targets.update': 'Changed the reply-time targets',
  'connector.call': 'Called a connector tool',
  'crm.sync_request': 'Asked for a CRM sync',
  'patient.view': 'Opened a patient record',
  'patient.list': 'Listed patients',
  'patient.update': 'Edited a patient in Dentrix',
  'patient.create': 'Registered a new patient',
  'gate.outreach_pause': 'Paused all outreach',
  'gate.outreach_resume': 'Resumed outreach',
  'gate.allowlist_add': 'Added a number to the demo allowlist',
  'gate.allowlist_remove': 'Removed a number from the demo allowlist',
  'conversation.view': 'Opened a conversation',
  'conversation.link_patient': 'Linked a conversation to a patient',
  'conversation.list': 'Opened the inbox',
  'conversation.start': 'Started a conversation with a patient',
};

/** The action's label; an action this build does not know yet shows as its key. */
export function actionLabel(action: string): string {
  return (AUDIT_ACTION_LABELS as Partial<Record<string, string>>)[action] ?? action;
}
