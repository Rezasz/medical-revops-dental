import type { AudienceInfo, SettingsIssue, WorkflowSummary } from '@contracts';

export const NAME_MAX = 80;

export type StartFrom = { kind: 'copy'; key: string } | { kind: 'blank'; audience: string };

/** The workflows a copy can start from: cadences only (the list holds no archived ones). */
export function copyOptions(workflows: WorkflowSummary[]): { value: string; label: string }[] {
  return workflows.filter((w) => w.pattern === 'cadence').map((w) => ({ value: w.key, label: w.name }));
}

/** The audiences a blank one can be for, each with its description, in the order the server gives. */
export function audienceOptions(audiences: AudienceInfo[]): { value: string; label: string }[] {
  return audiences.map((a) => ({ value: a.key, label: a.label }));
}

/** A name the form will send: 1 to 80 characters once trimmed. */
export const nameOk = (name: string): boolean => name.trim().length >= 1 && name.trim().length <= NAME_MAX;

/** The create body: `from` is a workflow's key for a copy, null for a blank one, which names its audience. The web never builds a key. */
export function createBody(name: string, from: StartFrom): { name: string; from: string | null; audience_key?: string } {
  const trimmed = name.trim();
  return from.kind === 'copy' ? { name: trimmed, from: from.key } : { name: trimmed, from: null, audience_key: from.audience };
}

/** The sentence for a refusal of the create request: the name's own issue, else a plain one. */
export function createIssueText(issues: SettingsIssue[]): string {
  const name = issues.find((i) => i.path === 'name');
  if (name?.code === 'digit_run') return "A name can't hold a phone number or any long run of digits.";
  return 'Check the name and what the workflow starts from.';
}

/** Whether Archive is offered: an admin, on a workflow that is neither seeded nor on. */
export const canArchive = (admin: boolean, w: { seeded: boolean; status: 'on' | 'off' }): boolean => admin && !w.seeded && w.status === 'off';

/** The Archive confirmation. */
export const archiveSentence = (name: string): string => `Archive ${name}? It disappears from the list. Patients in it stop where they are.`;

/** Where a created workflow opens. */
export const settingsPath = (key: string): string => `/workflows/${encodeURIComponent(key)}?tab=settings`;
