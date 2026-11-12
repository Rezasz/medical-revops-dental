// The morning huddle (FD-51, spec §6.11's fifteen lines): the 07:00 report for the front office. Each source is read on its
// own and marked ok or not; a failing source leaves its lines empty and the rest still builds. The stored body holds ids,
// times and counts, never a name: `named` fills the names from the mirror when the report is read. It reads only: no
// patient is contacted, and nothing here writes to Dentrix.

import {
  PRACTICE_TIME_ZONE,
  type HuddleBody,
  type HuddleGap,
  type PracticeProfile,
  type ReportSourceState,
  type SchedulingRules,
  type VisitRef,
} from '../contracts.js';
import type { ConnectorResult } from '../connectors/client.js';
import { daysBetween } from '../crm/labels.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { eligibilityForVisits } from '../exceptions/eligibility.js';
import type { AppointmentType, BlockKind, FreeInterval, Provider, ScheduleBlock, WaitlistEntry } from '../integrations/contracts/pms.js';
import { addDays, localParts, type LocalDate } from '../lib/time.js';
import { opensOn } from './days.js';
import { openChairTime, type OpenTime } from '../scheduling/openTime.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import { reserveReleased, type SlotContext } from '../scheduling/slots.js';
import { getPracticeProfile } from '../practice/profile.js';
import { rankCandidates, type PatientFacts } from '../waitlist/match.js';
import { minutesLabel, type ReportKind } from './types.js';

/** Lists on the huddle stop at this many rows (the totals still count them all). */
const CAP = 20;
const LONGEST_GAPS = 3;
/** A Dentrix call that has not answered in this long is a failed source, so one slow system cannot hold the whole report. */
const SOURCE_TIMEOUT_MS = 10_000;
/** At most this many gaps are matched against the waitlist. */
const MAX_GAPS_RANKED = 40;

const SOURCES = {
  mirror: 'Patient schedule',
  eligibility: 'Insurance checks',
  book: 'Open chair time',
  waitlist: 'Waitlist',
  notes: 'Clinical notes',
  items: 'Open items',
} as const;
type SourceId = keyof typeof SOURCES;

const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

// ───────────── the mirror ─────────────

interface TodayVisit {
  id: string;
  patient_id: string;
  provider_id: string;
  start: string;
  type: string;
  status: string;
}

const todaysVisits = (db: Db, date: LocalDate): TodayVisit[] =>
  db
    .prepare("SELECT id, patient_id, provider_id, start, type, status FROM crm_appointments WHERE date = ? AND status IN ('scheduled', 'confirmed', 'completed') ORDER BY start, id")
    .all(date) as TodayVisit[];

const refOf = (v: TodayVisit, labels: ReadonlyMap<string, string>): VisitRef => ({
  appointment_id: v.id,
  start: v.start,
  patient_id: v.patient_id,
  patient_name: null,
  type_label: labels.get(v.type) ?? v.type,
  provider_name: null,
});

/** One visit per patient (their first today), in the order of those visits. */
const firstVisits = (visits: readonly TodayVisit[], patients: ReadonlySet<string>): TodayVisit[] => {
  const seen = new Set<string>();
  return visits.filter((v) => {
    if (!patients.has(v.patient_id) || seen.has(v.patient_id)) return false;
    seen.add(v.patient_id);
    return true;
  });
};

const inList = (ids: readonly string[]): string => JSON.stringify(ids);

type MirrorLines = Pick<HuddleBody, 'patients_today' | 'by_provider' | 'unconfirmed' | 'balances' | 'medical_alerts' | 'high_value' | 'unscheduled_treatment'> & {
  totals: Pick<HuddleBody['totals'], 'unconfirmed' | 'high_value' | 'unscheduled_treatment'>;
};

function mirrorLines(db: Db, date: LocalDate, labels: ReadonlyMap<string, string>): MirrorLines {
  const visits = todaysVisits(db, date);
  const patientIds = [...new Set(visits.map((v) => v.patient_id))];
  const byProvider = new Map<string, number>();
  for (const v of visits) byProvider.set(v.provider_id, (byProvider.get(v.provider_id) ?? 0) + 1);

  const scheduled = visits.filter((v) => v.status === 'scheduled');
  const withBalance = db
    .prepare('SELECT patient_id FROM crm_balances WHERE total_cents > 0 AND patient_id IN (SELECT value FROM json_each(?))')
    .pluck()
    .all(inList(patientIds)) as string[];
  const alerts = db.prepare('SELECT COUNT(*) FROM crm_patients WHERE medical_alert = 1 AND id IN (SELECT value FROM json_each(?))').pluck().get(inList(patientIds)) as number;
  const untreated = new Set(db.prepare('SELECT id FROM crm_patients WHERE open_treatment_count > 0 AND id IN (SELECT value FROM json_each(?))').pluck().all(inList(patientIds)) as string[]);

  // A patient with a proposed priority A item in an open plan.
  const planRows = db
    .prepare("SELECT patient_id, items FROM crm_treatment_plans WHERE status = 'open' AND patient_id IN (SELECT value FROM json_each(?))")
    .all(inList(patientIds)) as { patient_id: string; items: string }[];
  const valuable = new Set<string>();
  for (const p of planRows) {
    let items: { priority?: unknown; status?: unknown }[] = [];
    try {
      items = JSON.parse(p.items) as typeof items;
    } catch {
      // written by the sync as JSON; a row that is not simply counts for nothing
    }
    if (items.some((i) => i.priority === 'A' && i.status === 'proposed')) valuable.add(p.patient_id);
  }

  const high = firstVisits(visits, valuable);
  const unscheduled = firstVisits(visits, untreated);
  return {
    patients_today: patientIds.length,
    by_provider: [...byProvider.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([provider_id, n]) => ({ provider_id, name: null, visits: n })),
    unconfirmed: scheduled.slice(0, CAP).map((v) => refOf(v, labels)),
    balances: new Set(withBalance).size,
    medical_alerts: alerts,
    high_value: high.slice(0, CAP).map((v) => refOf(v, labels)),
    unscheduled_treatment: unscheduled.slice(0, CAP).map((v) => refOf(v, labels)),
    totals: { unconfirmed: scheduled.length, high_value: high.length, unscheduled_treatment: unscheduled.length },
  };
}

/** Insured visits today whose insurance is not verified: the check failed, has not run, or waits to retry. */
function unverifiedInsurance(db: Db, date: LocalDate, labels: ReadonlyMap<string, string>): { list: VisitRef[]; total: number } {
  const visits = todaysVisits(db, date);
  const insured = new Set(
    db
      .prepare("SELECT id FROM crm_patients WHERE insurance_carrier IS NOT NULL AND insurance_carrier != '' AND id IN (SELECT value FROM json_each(?))")
      .pluck()
      .all(inList([...new Set(visits.map((v) => v.patient_id))])) as string[],
  );
  const mine = visits.filter((v) => insured.has(v.patient_id));
  const states = eligibilityForVisits(db, mine.map((v) => v.id));
  const open = mine.filter((v) => ['failed', 'unchecked', 'pending'].includes(states.get(v.id) ?? 'unchecked'));
  return { list: open.slice(0, CAP).map((v) => refOf(v, labels)), total: open.length };
}

// ───────────── Dentrix ─────────────

/** A pms call that gives up after SOURCE_TIMEOUT_MS and answers `timeout`, whatever the connector does with its own limits. */
async function call<T>(work: (signal: AbortSignal) => Promise<ConnectorResult<T>>, signal: AbortSignal): Promise<ConnectorResult<T>> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(SOURCE_TIMEOUT_MS)]);
  const pending = work(limit);
  // The abandoned call ends on its own within the connector's limits; a late failure of it is not an unhandled rejection.
  pending.catch(() => {});
  return await new Promise<ConnectorResult<T>>((resolve, reject) => {
    if (limit.aborted) return resolve({ ok: false, code: 'timeout' });
    const onAbort = (): void => resolve({ ok: false, code: 'timeout' });
    limit.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (v) => {
        limit.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        limit.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

interface Gap {
  provider_id: string;
  provider_kind: Provider['kind'];
  block_kind: BlockKind;
  start: string;
  end: string;
  minutes: number;
}

const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

interface Book {
  free: FreeInterval[];
  ctx: SlotContext;
  gaps: Gap[];
  doctorMinutes: number;
  emergency: HuddleBody['emergency_block'];
  emergencyGap: Gap | null;
}

/** Dentrix's free time for today: the gaps by provider (FD-35's call, then FD-28's openChairTime) and the emergency block. */
async function readBook(deps: AppDeps, date: LocalDate, now: Date, profile: PracticeProfile, rules: SchedulingRules, signal: AbortSignal): Promise<Book | null> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) return null;
  const [availability, blocks, providers] = await Promise.all([
    call((s) => pms.call('get_availability', { from: date, to: date }, s), signal),
    call((s) => pms.call('list_schedule_blocks', { from: date, to: date }, s), signal),
    call((s) => pms.call('list_providers', {}, s), signal),
  ]);
  if (!availability.ok || !blocks.ok || !providers.ok) return null;
  const free = availability.value.free;
  const kinds = new Map(providers.value.providers.map((p) => [p.id, p.kind] as const));
  const ctx: SlotContext = { rules, profile, providers: providers.value.providers, now };
  const open: OpenTime[] = openChairTime(free, date, { rules, profile, now });
  const gaps: Gap[] = open.flatMap((o) =>
    o.intervals.map((g) => ({ provider_id: o.provider_id, provider_kind: kinds.get(o.provider_id) ?? 'dentist', block_kind: g.block_kind, start: g.start, end: g.end, minutes: minutesOf(g.end) - minutesOf(g.start) })),
  );
  const doctorMinutes = gaps.filter((g) => g.provider_kind === 'dentist').reduce((sum, g) => sum + g.minutes, 0);

  // The reserve: held while any of its free time is before its release time, released after it, booked when none is left.
  const reserveBlocks = blocks.value.blocks.filter((b: ScheduleBlock) => b.date === date && b.kind === 'emergency_reserve');
  const reserveFree = free.filter((f) => f.date === date && f.block_kind === 'emergency_reserve').sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  let emergency: HuddleBody['emergency_block'] = { state: 'none', until: null };
  if (reserveBlocks.length > 0) {
    const first = reserveFree[0];
    if (!first) emergency = { state: 'booked', until: null };
    else emergency = { state: reserveFree.some((f) => !reserveReleased(f, now)) ? 'held' : 'released', until: first.hold_until };
  }
  const line = reserveFree[0];
  const emergencyGap: Gap | null = line
    ? { provider_id: line.provider_id, provider_kind: kinds.get(line.provider_id) ?? 'dentist', block_kind: 'emergency_reserve', start: line.start, end: line.end, minutes: minutesOf(line.end) - minutesOf(line.start) }
    : null;
  return { free, ctx, gaps, doctorMinutes, emergency, emergencyGap };
}

// ───────────── who to call ─────────────

type CallFirst = NonNullable<HuddleGap['call_first']>;

/** The visit type a gap of this block would be filled with: the waitlist's order prefers the freed visit's own type. */
const TYPE_OF_BLOCK: Record<BlockKind, AppointmentType> = {
  hygiene: 'prophy',
  major_production: 'crown_prep',
  restorative: 'filling',
  emergency_reserve: 'emergency',
  lunch: 'consult',
};

/** What the mirror knows of a waitlist entry's patient, in the shape FD-31's ranking reads. */
function factsOf(db: Db, patientId: string, today: LocalDate): PatientFacts | null {
  const p = db.prepare('SELECT phone, insurance_carrier, preferred_language FROM crm_patients WHERE id = ?').get(patientId) as
    | { phone: string | null; insurance_carrier: string | null; preferred_language: string }
    | undefined;
  if (!p) return null;
  const visits = db
    .prepare("SELECT id, type, date, start, status FROM crm_appointments WHERE patient_id = ? AND date >= ? AND status != 'cancelled' ORDER BY date, start, id")
    .all(patientId, today) as PatientFacts['visits'];
  return { mobile: p.phone, insured: p.insurance_carrier !== null, lang: p.preferred_language === 'es' ? 'es' : 'en', visits };
}

/** The most overdue recall patient with a mobile and no hygiene visit ahead, who is not in `skip`. */
function recallPatient(db: Db, today: LocalDate, skip: ReadonlySet<string>): CallFirst | null {
  const rows = db
    .prepare(
      `SELECT p.id, p.recall_due FROM crm_patients p
       WHERE p.status = 'active' AND p.phone IS NOT NULL AND p.recall_due IS NOT NULL AND p.recall_due < ?
         AND NOT EXISTS (SELECT 1 FROM crm_appointments a WHERE a.patient_id = p.id AND a.date >= ? AND a.type IN ('prophy', 'perio_maint') AND a.status NOT IN ('cancelled', 'no_show'))
       ORDER BY p.recall_due, p.id`,
    )
    .all(today, today) as { id: string; recall_due: string }[];
  const row = rows.find((r) => !skip.has(r.id));
  return row ? { patient_id: row.id, name: null, why: 'recall_overdue', days_overdue: daysBetween(row.recall_due, today) } : null;
}

/**
 * Who to call first for each gap, in time order: the waitlist's best candidate for it (FD-31's ranking, a patient named
 * once), else for a hygiene gap the most overdue recall patient. Keyed by provider and start.
 */
function callFirst(db: Db, book: Book, entries: readonly WaitlistEntry[] | null, today: LocalDate): Map<string, CallFirst | null> {
  const out = new Map<string, CallFirst | null>();
  const patients = new Map<string, PatientFacts>();
  for (const e of entries ?? []) {
    if (patients.has(e.patient_id)) continue;
    const facts = factsOf(db, e.patient_id, today);
    if (facts) patients.set(e.patient_id, facts);
  }
  const named = new Set<string>();
  const ordered = [...book.gaps].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.provider_id < b.provider_id ? -1 : a.provider_id > b.provider_id ? 1 : 0));
  for (const gap of ordered.slice(0, MAX_GAPS_RANKED)) {
    let pick: CallFirst | null = null;
    if (entries !== null) {
      const left = entries.filter((e) => !named.has(e.patient_id));
      const ranked = rankCandidates(
        { date: today, start: gap.start, end: gap.end, provider_id: gap.provider_id, type: TYPE_OF_BLOCK[gap.block_kind], patient_id: null },
        left,
        { free: book.free, ctx: book.ctx, patients },
      )[0];
      if (ranked) pick = { patient_id: ranked.entry.patient_id, name: null, why: 'waitlist', days_overdue: null };
    }
    if (pick === null && gap.provider_kind === 'hygienist') pick = recallPatient(db, today, named);
    if (pick !== null) named.add(pick.patient_id);
    out.set(`${gap.provider_id} ${gap.start}`, pick);
  }
  return out;
}

const gapOf = (g: Gap, who: CallFirst | null): HuddleGap => ({
  provider_id: g.provider_id,
  provider_name: null,
  block_kind: g.block_kind,
  start: g.start,
  end: g.end,
  minutes: g.minutes,
  call_first: who,
});

// ───────────── notes and items ─────────────

/** The practice day before `date` that the practice opened, or null within two weeks of closed days. */
function previousOpenDay(date: LocalDate, profile: PracticeProfile): LocalDate | null {
  for (let i = 1; i <= 14; i += 1) {
    const d = addDays(date, -i);
    if (opensOn(d, profile)) return d;
  }
  return null;
}

const openItems = (db: Db, types: readonly string[]): number =>
  db
    .prepare("SELECT COUNT(*) FROM conversations WHERE kind = 'operations' AND status != 'resolved' AND ops_type IN (SELECT value FROM json_each(?))")
    .pluck()
    .get(JSON.stringify(types)) as number;

// ───────────── the report ─────────────

const emptyBody = (date: LocalDate): HuddleBody => ({
  date,
  patients_today: 0,
  by_provider: [],
  unconfirmed: [],
  insurance_unverified: [],
  high_value: [],
  balances: 0,
  medical_alerts: 0,
  open_doctor_minutes: 0,
  hygiene_openings: [],
  emergency_block: { state: 'none', until: null },
  waitlist_matches: 0,
  unscheduled_treatment: [],
  prior_auth_outstanding: 0,
  referrals_outstanding: 0,
  incomplete_notes: { yesterday: 0, total: 0 },
  fill_the_open_time: [],
  totals: { unconfirmed: 0, insurance_unverified: 0, high_value: 0, unscheduled_treatment: 0 },
});

const byTime = (a: Gap, b: Gap): number => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.provider_id < b.provider_id ? -1 : a.provider_id > b.provider_id ? 1 : 0);

async function build(deps: AppDeps, now: Date, signal: AbortSignal): Promise<{ body: HuddleBody; sources: ReportSourceState[] }> {
  const { db } = deps;
  const date = localParts(now, PRACTICE_TIME_ZONE).date;
  const profile = getPracticeProfile(db, deps.log);
  const rules = getSchedulingRules(db, deps.log);
  const labels = new Map(rules.types.map((t) => [t.type as string, t.label]));
  const body = emptyBody(date);
  const ok: Record<SourceId, boolean> = { mirror: true, eligibility: true, book: true, waitlist: true, notes: true, items: true };
  /** Runs one source; a throw marks it and leaves its lines as they were. */
  const source = async (id: SourceId, run: () => void | Promise<void>): Promise<void> => {
    try {
      await run();
    } catch (err) {
      ok[id] = false;
      deps.log.warn({ source: id, err_class: classOf(err) }, 'huddle source failed');
    }
  };

  await source('mirror', () => {
    const m = mirrorLines(db, date, labels);
    const { totals, ...lines } = m;
    Object.assign(body, lines);
    Object.assign(body.totals, totals);
  });
  await source('eligibility', () => {
    const u = unverifiedInsurance(db, date, labels);
    body.insurance_unverified = u.list;
    body.totals.insurance_unverified = u.total;
  });

  let book: Book | null = null;
  await source('book', async () => {
    book = await readBook(deps, date, now, profile, rules, signal);
    if (book === null) throw new Error('book');
  });
  let entries: WaitlistEntry[] | null = null;
  await source('waitlist', async () => {
    const pms = deps.connectors.forRole('pms');
    const listed = pms ? await call((s) => pms.call('list_waitlist', {}, s), signal) : null;
    if (!listed?.ok || book === null) throw new Error('waitlist');
    entries = listed.value.entries;
  });
  // The gaps and who to call for them need the schedule; the waitlist, when it answered, comes first, else the recall list.
  const schedule = book as Book | null;
  if (schedule) {
    await source('book', () => {
      const who = callFirst(db, schedule, entries, date);
      const gapsWith = (gs: Gap[]): HuddleGap[] => gs.map((g) => gapOf(g, who.get(`${g.provider_id} ${g.start}`) ?? null));
      body.open_doctor_minutes = schedule.doctorMinutes;
      body.hygiene_openings = gapsWith(schedule.gaps.filter((g) => g.provider_kind === 'hygienist').sort(byTime).slice(0, CAP));
      body.emergency_block = schedule.emergency;
      const longest = schedule.gaps
        .filter((g) => g.block_kind !== 'emergency_reserve')
        .sort((a, b) => b.minutes - a.minutes || byTime(a, b))
        .slice(0, LONGEST_GAPS);
      body.fill_the_open_time = [...gapsWith(longest), ...(schedule.emergencyGap ? [gapOf(schedule.emergencyGap, null)] : [])];
      if (ok.waitlist) body.waitlist_matches = [...who.values()].filter((w) => w?.why === 'waitlist').length;
    });
  }

  await source('notes', async () => {
    const pms = deps.connectors.forRole('pms');
    const listed = pms ? await call((s) => pms.call('list_incomplete_notes', {}, s), signal) : null;
    if (!listed?.ok) throw new Error('notes');
    const yesterday = previousOpenDay(date, profile);
    body.incomplete_notes = { yesterday: listed.value.notes.filter((n) => n.date === yesterday).length, total: listed.value.notes.length };
  });
  await source('items', () => {
    body.prior_auth_outstanding = openItems(db, ['exc_prior_auth_ahcccs', 'exc_va_authorization']);
    body.referrals_outstanding = openItems(db, ['exc_referral']);
  });

  return { body, sources: (Object.keys(SOURCES) as SourceId[]).map((id) => ({ id, label: SOURCES[id], ok: ok[id] })) };
}

// ───────────── names ─────────────

/** The body with its names filled from the mirror: null where the row is gone. The stored body is left as it is. */
function named(db: Db, stored: HuddleBody): HuddleBody {
  const patient = db.prepare('SELECT first_name, last_name FROM crm_patients WHERE id = ?');
  const provider = db.prepare('SELECT name FROM crm_providers WHERE id = ?').pluck();
  const visitProvider = db.prepare('SELECT p.name FROM crm_appointments a JOIN crm_providers p ON p.id = a.provider_id WHERE a.id = ?').pluck();
  const nameOf = (id: string): string | null => {
    const r = patient.get(id) as { first_name: string; last_name: string } | undefined;
    return r ? `${r.first_name} ${r.last_name}`.trim() : null;
  };
  const providerName = (id: string): string | null => (provider.get(id) as string | undefined) ?? null;
  const visit = (v: VisitRef): VisitRef => ({ ...v, patient_name: nameOf(v.patient_id), provider_name: (visitProvider.get(v.appointment_id) as string | undefined) ?? null });
  const gap = (g: HuddleGap): HuddleGap => ({ ...g, provider_name: providerName(g.provider_id), call_first: g.call_first ? { ...g.call_first, name: nameOf(g.call_first.patient_id) } : null });
  return {
    ...stored,
    by_provider: stored.by_provider.map((p) => ({ ...p, name: providerName(p.provider_id) })),
    unconfirmed: stored.unconfirmed.map(visit),
    insurance_unverified: stored.insurance_unverified.map(visit),
    high_value: stored.high_value.map(visit),
    unscheduled_treatment: stored.unscheduled_treatment.map(visit),
    hygiene_openings: stored.hygiene_openings.map(gap),
    fill_the_open_time: stored.fill_the_open_time.map(gap),
  };
}

export const huddleReport: ReportKind<HuddleBody> = {
  key: 'morning_huddle',
  label: 'Morning huddle',
  audience: 'team',
  build,
  named,
  pushLine: (b) => `${b.totals.unconfirmed} unconfirmed · ${b.totals.insurance_unverified} insurance unverified · ${minutesLabel(b.open_doctor_minutes)} open`,
  figures: (b) => [
    { value: String(b.totals.unconfirmed), label: 'unconfirmed' },
    { value: String(b.totals.insurance_unverified), label: 'insurance unverified' },
    { value: String(b.balances), label: 'open balances' },
  ],
};
