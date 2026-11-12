import { auditActorOf, recordAudit } from '../audit/index.js';
import { PRACTICE_TIME_ZONE, type DemoJump, type DemoTimeRefusal, type DemoTimeView, type PracticeProfile, type SessionUser } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { demoOffsetMs, now, setDemoOffsetMs } from '../lib/clock.js';
import { addDays, localParts, weekdayOf, zonedInstant, type LocalDate } from '../lib/time.js';
import { MAX_OFFSET_MS, saveDemoOffset } from '../practice/demoTime.js';
import { getPracticeProfile } from '../practice/profile.js';
import { createMocksAdmin } from './mocksAdmin.js';
import { readNight } from './night.js';

// Demo time controls (plan FD-58, spec §6.14, §11): an admin on fictional data moves the practice clock forward, to 07:00
// on the next open day or by whole days, and the mocks and the scheduler follow. Time never moves back. Logs carry the
// offset and the outcome only.

export type JumpResult = DemoTimeView & { mocks: 'synced' | 'not_synced' | 'none'; ticked: boolean };

/** A refusal, with the code the route answers. */
export class DemoTimeError extends Error {
  override name = 'DemoTimeError';
  constructor(readonly code: DemoTimeRefusal) {
    super(code);
  }
}

/** The jump's tick runs the 07:00 huddle and the nightly checks at once; the jump waits this long for it, real time. */
export const TICK_WAIT_MS = 20_000;
const MAX_DAYS = 7;
// The next open day is within a month of any profile that opens at all, and a jump over 30 days is refused anyway.
const SEARCH_DAYS = 40;
const DAWN = '07:00';

const isOpenDay = (date: LocalDate, p: PracticeProfile): boolean => !p.holidays.includes(date) && p.hours[weekdayOf(date)] !== null;

/**
 * 07:00 practice time on the first open day after `now`: today when it is an open day and still before 07:00. Null when
 * the practice does not open within 40 days.
 */
export function next0700(at: Date, p: PracticeProfile): Date | null {
  const today = localParts(at, PRACTICE_TIME_ZONE).date;
  for (let i = 0; i <= SEARCH_DAYS; i += 1) {
    const date = addDays(today, i);
    if (!isOpenDay(date, p)) continue;
    const dawn = zonedInstant(date, DAWN, PRACTICE_TIME_ZONE);
    if (dawn.getTime() > at.getTime()) return dawn;
  }
  return null;
}

/**
 * Where a jump leaves the offset: the old offset plus the distance to the target. The cap is on the offset, which is
 * measured from real time, so exactly 30 days is allowed and anything past it is `too_far`. Pure: `now` is practice
 * time as the caller read it.
 */
export function planJump(at: Date, j: DemoJump, offsetMs: number, p: PracticeProfile): { ok: true; offset_ms: number } | { ok: false; code: 'too_far' } {
  const target = 'days' in j ? new Date(at.getTime() + j.days * 86_400_000) : next0700(at, p);
  if (target === null) return { ok: false, code: 'too_far' };
  const offset = offsetMs + (target.getTime() - at.getTime());
  return offset > MAX_OFFSET_MS ? { ok: false, code: 'too_far' } : { ok: true, offset_ms: offset };
}

const nightRunning = (deps: AppDeps): boolean => readNight(deps.db)?.state === 'running';

/** The clock as the Demo strip shows it. `next_0700` is the day after tomorrow's when the practice never opens. */
export function demoTimeView(deps: AppDeps): DemoTimeView {
  const at = now();
  const next = next0700(at, getPracticeProfile(deps.db, deps.log));
  return {
    now: at.toISOString(),
    offset_ms: demoOffsetMs(),
    fictional: deps.env.DATA_MODE === 'fictional',
    night_running: nightRunning(deps),
    next_0700: (next ?? at).toISOString(),
  };
}

/** Settles true when `work` finishes within `ms`, false after; a late or failed `work` is left to finish on its own. */
async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true, () => false), cut]);
  } finally {
    clearTimeout(timer);
  }
}

const classOf = (err: unknown): string => (err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(err.constructor.name) ? err.constructor.name : 'Error');

/**
 * Moves demo time. Refusals, in order: not fictional data, a night running, `days` outside 1 to 7, past 30 days. Then,
 * in one immediate transaction, the saved offset and the `settings.change` audit (if the audit throws the previous offset
 * stays, in memory too); then the mocks' clock (a failure is `not_synced`, no mocks `none`); then one scheduler tick,
 * awaited for `tickWaitMs` (`ticked` false past that: the tick goes on).
 */
export async function jumpDemoTime(deps: AppDeps, j: DemoJump, actor: SessionUser, opts: { tickWaitMs?: number } = {}): Promise<JumpResult> {
  const { db, log } = deps;
  if (deps.env.DATA_MODE !== 'fictional') throw new DemoTimeError('not_fictional');
  if (nightRunning(deps)) throw new DemoTimeError('night_running');
  if ('days' in j && !(Number.isInteger(j.days) && j.days >= 1 && j.days <= MAX_DAYS)) throw new DemoTimeError('invalid_request');
  // Planned and saved with no await between them, so two jumps never plan from the same offset.
  const before = demoOffsetMs();
  const plan = planJump(now(), j, before, getPracticeProfile(db, log));
  if (!plan.ok) {
    log.info({ offset_ms: before, outcome: plan.code }, 'demo time jump refused');
    throw new DemoTimeError(plan.code);
  }
  try {
    db.transaction(() => {
      saveDemoOffset(db, plan.offset_ms);
      recordAudit(db, { actor: auditActorOf(actor), action: 'settings.change', detail: { key: 'demo_offset' } });
    }).immediate();
  } catch (err) {
    // The rolled-back transaction leaves the database as it was; saveDemoOffset had already moved the clock in memory.
    setDemoOffsetMs(before);
    log.error({ offset_ms: before, outcome: 'failed', err_class: classOf(err) }, 'demo time jump failed');
    throw err;
  }

  let mocks: JumpResult['mocks'] = 'none';
  const admin = createMocksAdmin(deps.env);
  if (admin !== null) {
    try {
      await admin.setClock(plan.offset_ms);
      mocks = 'synced';
    } catch (err) {
      mocks = 'not_synced';
      log.warn({ offset_ms: plan.offset_ms, err_class: classOf(err) }, 'demo time jump: the mocks did not follow');
    }
  }
  const ticked = await within(deps.scheduler.tick(), opts.tickWaitMs ?? TICK_WAIT_MS);
  log.info({ offset_ms: plan.offset_ms, mocks, ticked }, 'demo time jump');
  return { ...demoTimeView(deps), mocks, ticked };
}
