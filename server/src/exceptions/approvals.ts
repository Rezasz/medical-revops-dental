// The approval queues (FD-57, spec §6.5, §6.12): an item with Approve and Decline that a later module fills (FD-75 posts,
// FD-70 review replies) by registering a kind. Nothing here sends anything: `approve` is the kind's own code, which runs
// only behind a person's click. Two queues, Content and Review replies, each its own check and `ops_type`.
//
// Imports are kept to modules that never import `checks.ts`: this file is imported by it, and a cycle would leave
// `contentApprovalCheck` unset when `checks.ts` builds its list.

import { z } from 'zod';
import type { ChecklistLine, ConversationRow, ExceptionView, ParamField } from '../contracts.js';
import { getConversation } from '../conversations/core.js';
import { setExplicitPromise } from '../conversations/promises.js';
import { listTeams } from '../conversations/teams.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow } from '../lib/clock.js';
import { addBusinessDays } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import type { WorkflowSeed } from '../workflows/types.js';
import { reviewReplyApproval } from '../reputation/approval.js';
import { contentApproval } from '../content/approval.js';
import { getCheck, raiseException, upsertCheck } from './store.js';
import type { Actor, CheckRow, ExceptionActionDef, ExceptionCheck } from './types.js';

/**
 * One thing a later module asks a person to approve. `message` of a failed `approve` is a fixed sentence the kind owns,
 * with no patient detail: it is shown on the card and kept (to 200 characters) in the row's `data`.
 */
export interface ApprovalKind {
  kind: string;
  workflow_key: 'content_approval' | 'review_reply_approval' | string;
  label: string;
  approve_label: string;
  due: { business_days: number } | { hours: number };
  approve(deps: AppDeps, ref: string, actor: Actor, signal: AbortSignal): Promise<{ ok: true; outcome: string } | { ok: false; message: string }>;
  decline(deps: AppDeps, ref: string, why: string | null, actor: Actor): Promise<void>;
}

/** FD-70 and FD-75 add theirs, one per line. */
export const APPROVAL_KINDS: readonly ApprovalKind[] = [
  reviewReplyApproval,
  contentApproval,
];

export class ApprovalError extends Error {
  override name = 'ApprovalError';
  constructor(readonly code: 'unknown_kind' | 'no_workflow') {
    super(code);
  }
}

export const approvalSettings = z.strictObject({
  // An existing team's key: checked where the db is at hand (the engine at a tick, params), as a schema holds no db.
  team_key: z.string().trim().min(1).max(48),
});
export type ApprovalSettings = z.infer<typeof approvalSettings>;

const MAX_MESSAGE = 200;
const MAX_PREVIEW = 12;
const HOUR_MS = 3_600_000;

/** The queue's team is its workflow's `team_key`. Read by SQL: importing the workflow store here would loop back to this file. */
function teamOf(db: Db, workflowKey: string): string {
  const raw = db
    .prepare('SELECT v.settings FROM workflows w JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = w.version WHERE w.key = ?')
    .pluck()
    .get(workflowKey) as string | undefined;
  const parsed = raw === undefined ? null : approvalSettings.safeParse(parseJson<unknown>(raw, null));
  if (!parsed?.success) throw new ApprovalError('no_workflow');
  return parsed.data.team_key;
}

/**
 * Opens the approval item for a kind. The title and preview are the caller's: they are shown as given and never checked
 * for a patient's name, so the caller keeps them free of one. An item already open for the same kind and ref is returned
 * as it is. An unknown kind throws.
 */
export function requestApproval(
  db: Db,
  kind: string,
  a: { ref: string; title: string; patient_id: string | null; preview: { label: string; value: string }[] },
  actor: Actor,
  kinds: readonly ApprovalKind[] = APPROVAL_KINDS,
): ConversationRow {
  const k = kinds.find((x) => x.kind === kind);
  if (!k) throw new ApprovalError('unknown_kind');
  const check = approvalCheck(k.workflow_key);
  const team = teamOf(db, k.workflow_key);
  const now = clockNow();
  return db
    .transaction(() => {
      const ref = `${k.kind}:${a.ref}`;
      const cur = getCheck(db, check.key, ref);
      const open = cur?.conversation_id == null ? null : getConversation(db, cur.conversation_id);
      if (open && open.status !== 'resolved') return open;
      const row = upsertCheck(db, {
        check_key: check.key,
        ref,
        patient_id: a.patient_id,
        state: 'pending',
        checked_at: now.toISOString(),
        // The kind's code, its two fixed labels, and the caller's preview (the caller owns what it says).
        data: {
          kind: k.kind,
          kind_label: k.label.slice(0, 80),
          approve_label: k.approve_label.slice(0, 80),
          preview: a.preview.slice(0, MAX_PREVIEW).map((p) => ({ label: String(p.label).slice(0, 60), value: String(p.value).slice(0, 500) })),
          line: null,
        },
      });
      const item = raiseException(db, check, row, { title: a.title, team_key: team, visitStart: null }, actor, now);
      const due = 'business_days' in k.due ? addBusinessDays(now, k.due.business_days, getPracticeProfile(db)) : new Date(now.getTime() + k.due.hours * HOUR_MS);
      setExplicitPromise(db, item.id, { kind: 'due', due_at: due.toISOString() }, actor);
      return getConversation(db, item.id) as ConversationRow;
    })
    .immediate();
}

// ───────────── the card ─────────────

const LINES = [{ id: 'approve', label: 'Approval', how: 'Approve runs the next step. If it cannot, the item stays here with the reason, and Approve can be tried again.' }] as const;

const strings = (v: unknown): { label: string; value: string }[] =>
  Array.isArray(v) ? v.filter((p): p is { label: string; value: string } => typeof p?.label === 'string' && typeof p?.value === 'string') : [];

function checklistOf(row: CheckRow): ChecklistLine[] {
  const message = typeof row.data.approve_message === 'string' ? row.data.approve_message : null;
  if (row.state !== 'pending') return [{ id: 'approve', label: LINES[0].label, state: 'ok', detail: null }];
  return [{ id: 'approve', label: LINES[0].label, state: message ? 'failed' : 'todo', detail: message }];
}

async function view(_deps: AppDeps, row: CheckRow): Promise<Pick<ExceptionView, 'checklist' | 'facts' | 'state_label'>> {
  const facts: { label: string; value: string }[] = [];
  if (typeof row.data.kind_label === 'string') facts.push({ label: 'Type', value: row.data.kind_label });
  facts.push(...strings(row.data.preview));
  // The action's own label is fixed ("Approve"); what approving does is the kind's.
  if (typeof row.data.approve_label === 'string') facts.push({ label: 'On approve', value: row.data.approve_label });
  return { checklist: checklistOf(row), facts, state_label: row.state === 'pending' ? 'Waiting for approval' : 'Closed' };
}

// ───────────── the actions ─────────────

const NAMES: Record<string, string> = { content_approval: 'Content approval', review_reply_approval: 'Review-reply approval' };

/** One queue's check: no jobs, a person's click does the work. Its `ops_type` is its own, as FD-54 finds a check by it. */
export const approvalCheck = (workflowKey: string): ExceptionCheck<ApprovalSettings> => ({
  key: workflowKey,
  ops_type: `exc_${workflowKey}`,
  label: Object.hasOwn(NAMES, workflowKey) ? (NAMES[workflowKey] as string) : workflowKey.replace(/_/g, ' '),
  requests: true,
  // Approve calls whatever the kind's code calls; the queue itself reads no connector.
  roles: [],
  settings: approvalSettings,
  params: (db): readonly ParamField[] => [
    { name: 'team_key', label: 'Team that approves', type: 'enum', options: listTeams(db).map((t) => ({ value: t.key, label: t.name })), default: 'front_office' },
  ],
  schedule: () => [],
  lines: LINES,
  run: async () => ({ checked: 0, failed: 0, cleared: 0, more: false }),
  view,
});

export const contentApprovalCheck = approvalCheck('content_approval');
export const reviewReplyApprovalCheck = approvalCheck('review_reply_approval');

const QUEUES = [contentApprovalCheck.key, reviewReplyApprovalCheck.key];

/** The kind a row was requested for, and the caller's own ref (the row's ref is `<kind>:<ref>`). */
function kindOf(kinds: readonly ApprovalKind[], row: CheckRow): { kind: ApprovalKind; ref: string } | null {
  const code = row.data.kind;
  const kind = typeof code === 'string' ? kinds.find((k) => k.kind === code) : undefined;
  return kind ? { kind, ref: row.ref.slice(kind.kind.length + 1) } : null;
}

/**
 * The two actions over a kind list. `approve` runs behind FD-54's lease (the runner takes it), so two clicks run the kind
 * once. The shipped pair reads `APPROVAL_KINDS`; a test hands its own list.
 */
export function approvalActions(kinds: () => readonly ApprovalKind[]): { approve: ExceptionActionDef; decline: ExceptionActionDef } {
  const approve: ExceptionActionDef = {
    name: 'approve',
    label: 'Approve',
    checks: QUEUES,
    primary: true,
    confirm: 'Approve this?',
    input: z.strictObject({}),
    when: (row) => row.state === 'pending',
    async run(ctx) {
      const found = kindOf(kinds(), ctx.row);
      if (ctx.dryRun) return { outcome: 'approved', resolve: true, preview: [{ label: 'The item', value: found ? `Runs "${found.kind.approve_label}", then closes` : 'Closes as approved' }] };
      // A kind that is no longer registered fails the same way a kind's own failure does: the item stays.
      const res = found ? await found.kind.approve(ctx.deps, found.ref, ctx.actor, ctx.signal) : { ok: false as const, message: 'This can no longer be approved here.' };
      if (res.ok) return { outcome: res.outcome, resolve: true };
      upsertCheck(ctx.deps.db, {
        check_key: ctx.row.check_key,
        ref: ctx.row.ref,
        patient_id: ctx.row.patient_id,
        state: ctx.row.state,
        data: { ...ctx.row.data, approve_message: res.message.trim().slice(0, MAX_MESSAGE), line: 'approve' },
      });
      return { outcome: 'approve_failed', resolve: false };
    },
  };
  const decline: ExceptionActionDef = {
    name: 'decline',
    label: 'Decline',
    checks: QUEUES,
    primary: false,
    confirm: null,
    input: z.strictObject({ why: z.string().trim().max(200).optional() }),
    when: (row) => row.state === 'pending',
    async fields() {
      return [{ name: 'why', label: 'Why? (optional)', type: 'text', max: 200 }];
    },
    async run(ctx, input) {
      if (ctx.dryRun) return { outcome: 'declined', resolve: true, preview: [{ label: 'The item', value: 'Closes as declined' }] };
      const found = kindOf(kinds(), ctx.row);
      // The reason goes to the kind; it is not kept here, so no event or audit row carries it.
      if (found) await found.kind.decline(ctx.deps, found.ref, typeof input.why === 'string' && input.why !== '' ? input.why : null, ctx.actor);
      return { outcome: 'declined', resolve: true };
    },
  };
  return { approve, decline };
}

export const { approve: approveAction, decline: declineAction } = approvalActions(() => APPROVAL_KINDS);

// ───────────── the seeds ─────────────

export const CONTENT_APPROVAL_SEED: WorkflowSeed = {
  key: 'content_approval',
  name: 'Content approval',
  description: 'Posts wait here for a person to approve or decline them.',
  pattern: 'exception',
  kind: null,
  settings: { team_key: 'front_office' },
  on_in_atlantic: true,
  banner: 'Posts arrive here once Content is set up.',
};

export const REVIEW_REPLY_APPROVAL_SEED: WorkflowSeed = {
  key: 'review_reply_approval',
  name: 'Review-reply approval',
  description: 'Drafted replies to reviews wait here for a person to approve or decline them.',
  pattern: 'exception',
  kind: null,
  settings: { team_key: 'front_office' },
  on_in_atlantic: true,
  banner: 'Review replies arrive here once Reputation is set up.',
};
