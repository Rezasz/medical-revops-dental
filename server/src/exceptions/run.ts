// The action runner (FD-54): one click on an open exception item. Every check is made before anything is written; a real
// run takes the row's lease so a double click acts once. Connector writes that later checks' actions make happen only
// here, after the lease. Nothing in an answer or a log carries more than ids, codes and field names.

import { auditActorOf, recordAudit } from '../audit/index.js';
import type { ExceptionActionResult, ExceptionErrorCode, SessionUser } from '../contracts.js';
import { addEvent } from '../conversations/core.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow } from '../lib/clock.js';
import { claimAction, clearException, releaseAction } from './store.js';
import { ConnectorUnavailable, type Actor } from './types.js';
import { exceptionView, findException, REGISTRY, type Registry } from './view.js';

const LEASE_MS = 60_000;

const refuse = (error: ExceptionErrorCode, message: string): ExceptionActionResult => ({ ok: false, error, message });

/** The conversation actor for a signed-in user: the owner is break-glass, staff carry their id. */
export const actorOf = (user: SessionUser | null): Actor => (user?.kind === 'staff' ? { kind: 'staff', id: user.staff_id } : { kind: 'break_glass' });

export async function runAction(
  deps: AppDeps,
  id: number,
  name: string,
  body: { input?: Record<string, unknown>; dry_run?: boolean },
  user: SessionUser | null,
  signal: AbortSignal,
  reg: Registry = REGISTRY,
): Promise<ExceptionActionResult> {
  const { db } = deps;
  const now = clockNow();
  const open = () => {
    const f = findException(db, id, reg);
    return f && f.item.status !== 'resolved' && f.row.conversation_id === f.item.id ? f : null;
  };
  let found = open();
  if (!found) return refuse('not_found', 'That item is not open.');
  const def = reg.actions.find((a) => a.name === name && a.checks.includes(found?.check.key ?? ''));
  if (!def) return refuse('not_found', 'No such action.');
  if (!def.when(found.row)) return refuse('state', 'This item has changed since it was shown.');
  const parsed = def.input.safeParse(body.input ?? {});
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'input'))];
    return refuse('invalid', `invalid: ${fields.join(', ')}`);
  }
  const dryRun = body.dry_run === true;
  const actor = actorOf(user);

  if (!dryRun && !claimAction(db, found.row.id, LEASE_MS)) return refuse('busy', 'Someone is already working on this item.');
  try {
    if (!dryRun) {
      // The lease is ours: look again, since the row may have moved between the first look and the claim.
      found = open();
      if (!found || !def.when(found.row)) return refuse('state', 'This item has changed since it was shown.');
    }
    const result = await def.run({ deps, row: found.row, item: found.item, actor, dryRun, now, signal }, parsed.data);
    if (!dryRun) {
      const { item, row } = found;
      db.transaction(() => {
        addEvent(db, item.id, 'exception', { check: row.check_key, action: def.name, outcome: result.outcome }, actor, now.toISOString());
        recordAudit(db, {
          actor: auditActorOf(user),
          action: 'exception.action',
          target: { kind: 'exception', id: item.id },
          detail: { check: row.check_key, action: def.name, outcome: result.outcome },
        });
        if (result.resolve) clearException(db, row, result.outcome, actor);
      }).immediate();
    }
    const after = findException(db, id, reg) ?? found;
    return {
      ok: true,
      outcome: result.outcome,
      dry_run: dryRun,
      preview: result.preview ?? null,
      fill: result.fill ?? null,
      view: await exceptionView(deps, after, now, signal, reg),
    };
  } catch (err) {
    // A connector that did not answer leaves everything as it was; anything else is the caller's to log.
    if (err instanceof ConnectorUnavailable) return refuse('unavailable', "We couldn't reach the connector. Nothing was changed.");
    throw err;
  } finally {
    if (!dryRun) releaseAction(db, found?.row.id ?? 0);
  }
}
