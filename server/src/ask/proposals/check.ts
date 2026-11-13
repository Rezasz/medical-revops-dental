// The assistant's proposals as a pattern-3 check (plan FD-60): the workflow page shows "Proposed → Your OK → Ran" with
// the declines and expiries as exits. Its one job, `expire`, runs every 5 minutes and expires what real time has passed
// (each audited as the system's `decide expire`); it raises no item, as a proposal is a card in its maker's ask, not an
// item in a queue. Its live view counts the proposals table itself.
//
// A leaf: `exceptions/checks.ts` and `workflows/seeds.ts` import this file, and `workflows/store.ts` seeds from
// `seeds.ts`, so it imports only the proposals store, the exception types, the contracts, the database and lib. Anything
// that led back to those lists would be a load-order cycle (FD-51's F1). Teams are read by SQL for that reason.

import { z } from 'zod';
import type { ExceptionLive, ParamField } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import type { ExceptionCheck } from '../../exceptions/types.js';
import { realNowMs } from '../../lib/clock.js';
import type { WorkflowSeed } from '../../workflows/types.js';
import { expireProposals } from './store.js';

const KEY = 'assistant_proposals';
const EVERY_MINUTES = 5;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const ENDS = ['done', 'failed', 'declined', 'expired'] as const;

const proposalsSettings = z.strictObject({
  // An existing team's key, as every check's settings hold one.
  team_key: z.string().trim().min(1).max(48),
});
type ProposalsSettings = z.infer<typeof proposalsSettings>;

const LINES = [
  { id: 'proposed', label: 'Proposed', how: 'The assistant prepared a change and checked it with a dry run; it waits for its maker.' },
  { id: 'your_ok', label: 'Your OK', how: 'Only its maker can approve it, within 10 minutes, once.' },
  { id: 'ran', label: 'Ran', how: 'It ran through the same path a person uses, with its checks again.' },
] as const;

function live(db: Db, now: Date): ExceptionLive {
  const count = (sql: string, ...args: unknown[]): number => db.prepare(sql).pluck().get(...args) as number;
  const since = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const made = count('SELECT COUNT(*) FROM assistant_proposals WHERE created_at >= ?', since);
  const pending = count("SELECT COUNT(*) FROM assistant_proposals WHERE state = 'pending'");
  const running = count("SELECT COUNT(*) FROM assistant_proposals WHERE state = 'running'");
  const ended = db.prepare('SELECT state, COUNT(*) AS n FROM assistant_proposals WHERE decided_at >= ? GROUP BY state').all(since) as { state: string; n: number }[];
  const by_outcome: Record<string, number> = {};
  for (const e of ENDS) {
    const n = ended.find((r) => r.state === e)?.n ?? 0;
    if (n > 0) by_outcome[e] = n;
  }
  const last = db.prepare('SELECT last_run_at, last_error_class FROM exception_runs WHERE check_key = ? AND last_run_at IS NOT NULL ORDER BY last_run_at DESC LIMIT 1').get(KEY) as
    | { last_run_at: string; last_error_class: string | null }
    | undefined;
  const failing: Record<string, number> = { proposed: pending, your_ok: running, ran: 0 };
  return {
    at: now.toISOString(),
    check: KEY,
    schedule: `Every ${EVERY_MINUTES} minutes`,
    connected: true,
    last_run_at: last?.last_run_at ?? null,
    last_error_class: last?.last_error_class ?? null,
    next_run_at: last ? new Date(Date.parse(last.last_run_at) + EVERY_MINUTES * MINUTE_MS).toISOString() : now.toISOString(),
    // A request check's "opened" figure: the proposals made this week.
    checked_7d: made,
    failed_7d: made,
    open: pending,
    at_risk: 0,
    cleared_7d: Object.values(by_outcome).reduce((a, b) => a + b, 0),
    by_reason: {},
    by_outcome,
    lines: LINES.map((l) => ({ ...l, failing_open: failing[l.id] ?? 0 })),
    actions: [],
  };
}

export const proposalsCheck: ExceptionCheck<ProposalsSettings> = {
  key: KEY,
  ops_type: `exc_${KEY}`,
  label: 'Assistant proposals',
  requests: true,
  // It calls no connector.
  roles: [],
  settings: proposalsSettings,
  params: (db): readonly ParamField[] => [
    {
      name: 'team_key',
      label: 'Team',
      type: 'enum',
      options: (db.prepare('SELECT key, name FROM teams ORDER BY id').all() as { key: string; name: string }[]).map((t) => ({ value: t.key, label: t.name })),
      default: 'front_office',
    },
  ],
  schedule: () => [{ job: 'expire', kind: 'every', every_minutes: EVERY_MINUTES }],
  lines: LINES,
  async run(deps, _wf, job) {
    if (job !== 'expire') return { checked: 0, failed: 0, cleared: 0, more: false };
    return { checked: expireProposals(deps.db, realNowMs()), failed: 0, cleared: 0, more: false };
  },
  // Never reached: a proposal opens no item.
  view: async () => ({ checklist: [], facts: [], state_label: 'That item is not open.' }),
  live,
};

export const PROPOSALS_SEED: WorkflowSeed = {
  key: KEY,
  name: 'Assistant proposals',
  description: 'Changes the assistant prepared in ⌘K, each waiting for its maker’s OK: what was proposed, approved and run.',
  pattern: 'exception',
  kind: null,
  settings: { team_key: 'front_office' },
  on_in_atlantic: true,
  banner: null,
};
