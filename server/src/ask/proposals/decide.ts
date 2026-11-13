// Making and deciding the assistant's proposals (plan FD-60, spec §6.6). `propose` is all a propose tool does: the
// kind's dry run, one pending row with its audit, and a token for its maker. `approveProposal` runs it, in the
// contract's order, each refusal changing nothing:
//   1. the row exists (404 not_found), and it is the asker's (403 not_yours, the same for anyone else);
//   2. the token verifies against the row's own values (409 invalid_token): the request carries only the token, so
//      nothing it sends can change what runs;
//   3. not expired by real time (409 expired; the row becomes expired);
//   4. the kind allowed for the role read from the database now (403 not_allowed);
//   5. the one conditional claim, pending → running (409 used);
//   6. the kind's execute, then done with its outcome or failed with its code.
// A row left running by a crash is never run again. Logs carry proposal ids, kinds, states and codes, never args, a
// body, a name or a token.

import type { ProposalKind, ProposalView, SessionUser } from '../../contracts.js';
import type { AppDeps } from '../../deps.js';
import { parseSettingsKey } from '../../integrations/crypto.js';
import { realNowMs } from '../../lib/clock.js';
import { kindNamed, mayPropose, type ProposeCtx } from './kinds.js';
import { claimProposal, declineRow, expireRow, getProposal, insertProposal, proposalView, settleProposal, userKeyOf, type ProposalRow } from './store.js';
import { argsHash, proposalKey, signProposal, verifyProposal } from './token.js';

export { expireProposals } from './store.js';

const STATUS = { not_found: 404, not_yours: 403, invalid_token: 409, expired: 409, not_allowed: 403, used: 409 } as const;
export type ProposalErrorCode = keyof typeof STATUS;

export class ProposalError extends Error {
  readonly status: number;
  constructor(readonly code: ProposalErrorCode) {
    super(code);
    this.name = 'ProposalError';
    this.status = STATUS[code];
  }
}

const keyOf = (deps: AppDeps): Buffer => proposalKey(parseSettingsKey(deps.env.SETTINGS_KEY));
const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/** The kind's dry run, then one pending row and its audit; the view carries the token, for its maker only. Sends nothing. */
export async function propose(
  deps: AppDeps,
  user: SessionUser,
  kind: ProposalKind,
  input: unknown,
  ctx: ProposeCtx,
  signal: AbortSignal,
): Promise<{ ok: true; proposal: ProposalView } | { ok: false; code: string }> {
  const def = kindNamed(kind);
  if (!def || !mayPropose(user, def)) return { ok: false, code: 'not_allowed' };
  const parsed = def.input.safeParse(input);
  if (!parsed.success) return { ok: false, code: 'invalid_input' };
  const prepared = await def.prepare(deps, user, parsed.data, ctx, signal);
  if (!prepared.ok) {
    deps.log.info({ kind, code: prepared.code }, 'ask proposal refused');
    return prepared;
  }
  const row = insertProposal(deps.db, user, kind, prepared.args, prepared.preview);
  deps.log.info({ proposal: row.id, kind, state: row.state }, 'ask proposal made');
  return { ok: true, proposal: proposalView(deps.db, row, signProposal(keyOf(deps), row)) };
}

/** The user as the database has them now: a staff member's role and active flag, never the session's copy. */
function asNow(deps: AppDeps, user: SessionUser): SessionUser | null {
  if (user.kind !== 'staff') return user;
  const a = deps.db.prepare('SELECT role, active FROM agents WHERE id = ?').get(user.staff_id) as { role: 'admin' | 'staff'; active: number } | undefined;
  if (!a || a.active !== 1) return null;
  return { kind: 'staff', staff_id: user.staff_id, role: a.role };
}

function refuse(deps: AppDeps, row: Pick<ProposalRow, 'id' | 'kind'> | null, code: ProposalErrorCode): never {
  deps.log.info({ proposal: row?.id ?? null, kind: row?.kind ?? null, code }, 'ask proposal refused');
  throw new ProposalError(code);
}

function mine(deps: AppDeps, user: SessionUser, id: number): ProposalRow {
  const row = getProposal(deps.db, id);
  if (!row) return refuse(deps, null, 'not_found');
  if (row.user_key !== userKeyOf(user)) return refuse(deps, null, 'not_yours');
  return row;
}

export async function approveProposal(deps: AppDeps, user: SessionUser, id: number, token: string, signal: AbortSignal): Promise<ProposalView> {
  const { db, log } = deps;
  const row = mine(deps, user, id);
  // The row's own values, its args hashed again: a row changed after signing does not verify.
  const fields = { id: row.id, user_key: row.user_key, kind: row.kind, args_hash: argsHash(JSON.parse(row.args) as unknown), expires_ms: row.expires_ms };
  if (!verifyProposal(keyOf(deps), token, fields)) return refuse(deps, row, 'invalid_token');
  if (realNowMs() >= row.expires_ms) {
    expireRow(db, row);
    return refuse(deps, row, 'expired');
  }
  const def = kindNamed(row.kind);
  const now = asNow(deps, user);
  if (!def || !now || !mayPropose(now, def)) return refuse(deps, row, 'not_allowed');
  if (!claimProposal(db, row.id)) return refuse(deps, row, 'used');
  let result: { ok: true; outcome: string } | { ok: false; code: string };
  try {
    const args = def.args.safeParse(JSON.parse(row.args) as unknown);
    result = args.success ? await def.execute(deps, now, args.data, row.id, signal) : { ok: false, code: 'invalid_args' };
  } catch (err) {
    log.error({ proposal: row.id, kind: row.kind, err_class: classOf(err) }, 'ask proposal failed');
    result = { ok: false, code: 'internal' };
  }
  const settled = settleProposal(db, getProposal(db, row.id) as ProposalRow, now, result);
  log.info({ proposal: settled.id, kind: settled.kind, state: settled.state, code: settled.error }, 'ask proposal decided');
  return proposalView(db, settled, null);
}

/** pending → declined, by its maker only. */
export function declineProposal(deps: AppDeps, user: SessionUser, id: number): ProposalView {
  const row = mine(deps, user, id);
  if (!declineRow(deps.db, row, user)) return refuse(deps, row, 'used');
  const now = getProposal(deps.db, row.id) as ProposalRow;
  deps.log.info({ proposal: now.id, kind: now.kind, state: now.state }, 'ask proposal decided');
  return proposalView(deps.db, now, null);
}
