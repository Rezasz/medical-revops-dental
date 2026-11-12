// AR aging (FD-52, spec §6.5 pattern 4): nightly, for Billing, the mirror's open balances by age, how each bucket moved
// since the same weekday a week ago, and the oldest accounts. Read from the CRM mirror; it contacts no one. Amounts are
// staff-facing only: the stored body holds ids and cents, never a name, and no push or log line carries an amount.

import { PRACTICE_TIME_ZONE, type ArAgingBody, type ArBucket, type ReportSourceState } from '../contracts.js';
import { parseJson, type Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { addDays, localParts, type LocalDate } from '../lib/time.js';
import { BUCKETS } from '../workflows/audiences/balanceAging.js';
import { activeRunFor } from '../workflows/runs.js';
import type { ReportKind } from './types.js';

const KEY = 'ar_aging';
/** The comparison is the report of the same weekday the week before. */
const COMPARE_DAYS = 7;
const OLDEST = 20;

// The server's bucket list and the contract's type must agree: a bucket added to one fails to compile here.
const _buckets: readonly ArBucket[] = BUCKETS;
void _buckets;

const SOURCES = { balances: 'Open balances', follow_up: 'Balance reminders' } as const;
type SourceId = keyof typeof SOURCES;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/** The cents per bucket of this workflow's stored report for a day, or null: no report that day, or one that is unreadable. */
function storedBuckets(db: Db, day: LocalDate): Map<ArBucket, number> | null {
  const raw = db.prepare('SELECT body FROM report_runs WHERE workflow_key = ? AND day = ?').pluck().get(KEY, day) as string | undefined;
  if (raw === undefined) return null;
  const buckets = parseJson<Partial<ArAgingBody> | null>(raw, null)?.buckets;
  if (!Array.isArray(buckets)) return null;
  return new Map(buckets.flatMap((b) => (typeof b?.cents === 'number' ? [[b.bucket, b.cents] as const] : [])));
}

const emptyBody = (day: LocalDate): ArAgingBody => ({
  as_of: day,
  buckets: BUCKETS.map((bucket) => ({ bucket, cents: 0, accounts: 0, change_cents: null })),
  total_cents: 0,
  oldest: [],
});

function readBalances(db: Db, body: ArAgingBody, day: LocalDate): void {
  const sums = db
    .prepare(
      `SELECT COALESCE(SUM(total_cents), 0) AS total, COALESCE(SUM(d0_30), 0) AS d0_30, COALESCE(SUM(d31_60), 0) AS d31_60,
              COALESCE(SUM(d61_90), 0) AS d61_90, COALESCE(SUM(d90_plus), 0) AS d90_plus,
              COALESCE(SUM(d0_30 > 0), 0) AS n_d0_30, COALESCE(SUM(d31_60 > 0), 0) AS n_d31_60,
              COALESCE(SUM(d61_90 > 0), 0) AS n_d61_90, COALESCE(SUM(d90_plus > 0), 0) AS n_d90_plus
         FROM crm_balances`,
    )
    .get() as Record<string, number>;
  const before = storedBuckets(db, addDays(day, -COMPARE_DAYS));
  body.total_cents = sums.total ?? 0;
  body.buckets = BUCKETS.map((bucket) => {
    const cents = sums[bucket] ?? 0;
    const prior = before?.get(bucket);
    return { bucket, cents, accounts: sums[`n_${bucket}`] ?? 0, change_cents: prior === undefined ? null : cents - prior };
  });
}

function readOldest(db: Db, body: ArAgingBody): void {
  // Most owed past 90 days first, then the larger balance, then the id so the order never wobbles.
  const rows = db
    .prepare('SELECT patient_id, total_cents, d90_plus FROM crm_balances WHERE total_cents > 0 ORDER BY d90_plus DESC, total_cents DESC, patient_id LIMIT ?')
    .all(OLDEST) as { patient_id: string; total_cents: number; d90_plus: number }[];
  body.oldest = rows.map((r) => ({
    patient_id: r.patient_id,
    patient_name: null,
    total_cents: r.total_cents,
    d90_plus_cents: r.d90_plus,
    in_workflow: activeRunFor(db, r.patient_id, 'balance') !== null,
  }));
}

async function build(deps: AppDeps, now: Date): Promise<{ body: ArAgingBody; sources: ReportSourceState[] }> {
  const { db } = deps;
  const day = localParts(now, PRACTICE_TIME_ZONE).date;
  const body = emptyBody(day);
  const ok: Record<SourceId, boolean> = { balances: true, follow_up: true };
  /** Runs one source; a throw marks it and leaves its lines as they were. */
  const source = (id: SourceId, run: () => void): void => {
    try {
      run();
    } catch (err) {
      ok[id] = false;
      deps.log.warn({ workflow: KEY, source: id, err_class: classOf(err) }, 'ar aging source failed');
    }
  };
  source('balances', () => readBalances(db, body, day));
  source('follow_up', () => readOldest(db, body));
  deps.log.info({ workflow: KEY, day, accounts: body.buckets.reduce((n, b) => n + b.accounts, 0), listed: body.oldest.length }, 'ar aging built');
  return { body, sources: (Object.keys(SOURCES) as SourceId[]).map((id) => ({ id, label: SOURCES[id], ok: ok[id] })) };
}

/** The body with its names filled from the mirror: null where the row is gone. The stored body is left as it is. */
function named(db: Db, stored: ArAgingBody): ArAgingBody {
  const patient = db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?');
  return {
    ...stored,
    oldest: stored.oldest.map((o) => {
      const p = patient.get(o.patient_id) as { first_name: string; last_name: string } | undefined;
      return { ...o, patient_name: p ? `${p.first_name} ${p.last_name}`.trim() : null };
    }),
  };
}

export const arAgingReport: ReportKind<ArAgingBody> = {
  key: KEY,
  label: 'AR aging',
  audience: 'team',
  // An admin may move the nightly run to the evening (19:00-23:45).
  evening: true,
  build: (deps, now) => build(deps, now),
  named,
  // No amount, no name: a push is read on a locked screen.
  pushLine: () => 'AR aging is ready',
};
