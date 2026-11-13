// The content reaper (FD-145): an automation's draft that a dead process made and never submitted. The claim and the
// draft commit together, and the submit comes after, so a crash, or stop()'s abort, between the two leaves a draft no
// round submits, and the claim stops the automation from making it again. startContentAutomations takes these ids at
// start, before any round of this process (main.ts starts the jobs before the app listens), and submits them through
// FD-75's submitItem as the system at its first round: the content check and the featured patient's consent decide
// review or needs consent, as for any automation's draft. Version 1 means never moved and never edited, since every
// move and every edit adds 1, so a draft a person touched is never submitted. Logs carry item ids, counts and codes.

import type { Actor } from '../exceptions/types.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { ContentError } from './core.js';
import { submitItem } from './store.js';

const SYSTEM: Actor = { kind: 'system' };

/** The automations' drafts still in drafting at version 1: read once, at the job's start. */
export function takeOrphanDrafts(db: Db): number[] {
  return db
    .prepare(
      `SELECT i.id FROM content_automation_runs r JOIN content_items i ON i.id = r.item_id
       WHERE i.status = 'drafting' AND i.version = 1 ORDER BY i.id`,
    )
    .pluck()
    .all() as number[];
}

/**
 * Submits each draft that is still drafting at version 1, read again just before, as the system. A ContentError leaves
 * it a draft for staff, as the runner's submit does; an aborted signal stops the loop. Answers how many moved.
 */
export async function submitOrphanDrafts(deps: AppDeps, ids: readonly number[], signal: AbortSignal): Promise<number> {
  let submitted = 0;
  for (const id of ids) {
    if (signal.aborted) break;
    const cur = deps.db.prepare('SELECT status, version FROM content_items WHERE id = ?').get(id) as { status: string; version: number } | undefined;
    if (!cur || cur.status !== 'drafting' || cur.version !== 1) continue;
    try {
      // submitItem reads the row before its first await, so nothing moves it between this read and that one; a move
      // during its consent read makes its own move stale.
      await submitItem(deps, id, SYSTEM, signal);
      submitted += 1;
    } catch (err) {
      if (!(err instanceof ContentError)) throw err;
      deps.log.warn({ item: id, code: err.code }, 'content orphan draft not submitted');
    }
  }
  if (ids.length > 0) deps.log.info({ count: ids.length, submitted, items: ids }, 'content orphan drafts submitted');
  return submitted;
}
