import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import { listScenarios } from '../../assistant/scenarios.js';
import { addressOk } from '../../conversations/core.js';
import { listTeams } from '../../conversations/teams.js';
import type { Db } from '../../db/core.js';
import type { AppDeps } from '../../deps.js';
import { getPracticeProfile } from '../../practice/profile.js';
import { addDays, localParts, type LocalDate } from '../../lib/time.js';
import { listWorkflows } from '../../workflows/store.js';
import type { HistoryBooking, HistoryContext } from './types.js';

// The facts a day's plan reads (FD-78): who the patients are, which bookings the assistant and the online page made,
// which invented numbers are free, and the practice's teams, scenarios and workflows. Built once at the start of a run
// from the mirror, the database and mock Dentrix's own appointments, so every booking history writes about exists
// there. Logs carry counts and error classes, never a name, a number or a date.

/** list_appointments takes at most 62 days from one date to the other; a span of 62 days (61 apart) is inside that. */
export const BOOKING_SPAN_DAYS = 62;
/**
 * A booking is made up to 40 days before its visit (the mock's lead), and a window visit sits up to 21 days ahead of
 * today; the visits are read this far past the window's last day.
 */
export const BOOKING_READ_AHEAD_DAYS = 62;

/** Why a context could not be built: a code only, never a message from Dentrix. */
export class HistoryContextError extends Error {
  override name = 'HistoryContextError';
  constructor(readonly code: 'no_pms' | 'pms_failed' | 'mirror_empty') {
    super(`demo history context: ${code}`);
  }
}

export interface HistoryWindow {
  seed: number;
  anchor: Date;
  /** 28-91 practice days, the last ending the day before the anchor's own day */
  days: number;
}

/** The window's first and last practice day: `days` whole days that end on the day before the anchor's. */
export function historyWindow(anchor: Date, days: number): { from: LocalDate; to: LocalDate } {
  const today = localParts(anchor, PRACTICE_TIME_ZONE).date;
  return { from: addDays(today, -days), to: addDays(today, -1) };
}

/** Invented numbers: the four Arizona area codes with 555-01xx, as the mock mirror's patients and the mocks hold them. */
function numberPool(): string[] {
  return ['480', '520', '602', '623'].flatMap((area) => Array.from({ length: 100 }, (_, n) => `+1${area}55501${String(n).padStart(2, '0')}`));
}

function loadFreeNumbers(db: Db, held: ReadonlySet<string>, practicePhone: string): string[] {
  const taken = new Set<string>(held);
  taken.add(practicePhone);
  // An address that opted out on any channel is not an invented caller to ring or text
  for (const address of db.prepare('SELECT address FROM channel_opt_outs').pluck().all() as string[]) taken.add(address);
  for (const phone of db.prepare('SELECT phone FROM crm_patients WHERE phone IS NOT NULL').pluck().all() as string[]) taken.add(phone);
  for (const phone of db.prepare('SELECT whatsapp FROM agents').pluck().all() as string[]) taken.add(phone);
  return numberPool().filter((n) => !taken.has(n));
}

async function readBookings(deps: Pick<AppDeps, 'connectors'>, from: LocalDate, to: LocalDate, signal: AbortSignal | undefined): Promise<HistoryBooking[]> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) throw new HistoryContextError('no_pms');
  const out: HistoryBooking[] = [];
  const last = addDays(to, BOOKING_READ_AHEAD_DAYS);
  for (let start = from; start <= last; start = addDays(start, BOOKING_SPAN_DAYS)) {
    const end = addDays(start, BOOKING_SPAN_DAYS - 1);
    const res = await pms.call('list_appointments', { from: start, to: end < last ? end : last }, signal);
    if (!res.ok) throw new HistoryContextError('pms_failed');
    for (const a of res.value.appointments) {
      if (a.booked_by === 'staff') continue;
      const made = localParts(new Date(a.created_at), PRACTICE_TIME_ZONE).date;
      // Made inside the window, and not after its own visit (a booking stamped late by a record's first day)
      if (made < from || made > to || a.date < made) continue;
      out.push({
        appointment_id: a.id,
        patient_id: a.patient_id,
        booked_by: a.booked_by,
        created_at: a.created_at,
        date: a.date,
        start: a.start,
        type: a.type,
        end: a.end,
        provider_id: a.provider_id,
        operatory_id: a.operatory_id,
      });
    }
  }
  return out.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.appointment_id.localeCompare(b.appointment_id));
}

interface PatientRaw {
  id: string;
  first_name: string;
  phone: string | null;
  email: string | null;
  preferred_language: string;
  contact_sms: number;
  contact_email: number;
}

/**
 * Builds the context. A booking whose patient is not in the mirror is left out: history only writes about patients
 * the app knows. Throws HistoryContextError for no `pms` connector, a failed read, or an empty mirror.
 */
export async function buildHistoryContext(deps: Pick<AppDeps, 'db' | 'connectors'>, w: HistoryWindow, signal?: AbortSignal): Promise<HistoryContext> {
  const { db } = deps;
  const { from, to } = historyWindow(w.anchor, w.days);
  const profile = getPracticeProfile(db);

  const rows = db.prepare('SELECT id, first_name, phone, email, preferred_language, contact_sms, contact_email FROM crm_patients ORDER BY id').all() as PatientRaw[];
  if (rows.length === 0) throw new HistoryContextError('mirror_empty');
  const optedOut = new Set(
    (db.prepare('SELECT channel, address FROM channel_opt_outs').all() as { channel: string; address: string }[]).map((o) => `${o.channel}:${o.address}`),
  );
  const patients = rows.map((r) => {
    const phone = r.phone !== null && addressOk('sms', r.phone) ? r.phone : null;
    const email = r.email !== null && addressOk('email', r.email.toLowerCase()) ? r.email.toLowerCase() : null;
    return {
      id: r.id,
      first_name: r.first_name,
      phone,
      email,
      lang: r.preferred_language === 'es' ? ('es' as const) : ('en' as const),
      contact: {
        sms: r.contact_sms === 1 && phone !== null && !optedOut.has(`sms:${phone}`),
        email: r.contact_email === 1 && email !== null && !optedOut.has(`email:${email}`),
      },
    };
  });
  const known = new Set(patients.map((p) => p.id));

  const bookings = (await readBookings(deps, from, to, signal)).filter((b) => known.has(b.patient_id));

  // Threads history wrote itself (`demo = 1`) are not taken: a run that resumes after a restart builds the same context
  // the run began with, so it plans the same days.
  const takenAddresses = new Set(
    (db.prepare("SELECT channel, address FROM conversations WHERE kind = 'patient' AND demo = 0").all() as { channel: string; address: string }[]).map((r) => `${r.channel}:${r.address}`),
  );
  const held = new Set<string>();
  for (const key of takenAddresses) {
    const [channel, ...rest] = key.split(':');
    if (channel === 'sms' || channel === 'voice' || channel === 'whatsapp') held.add(rest.join(':'));
  }

  return {
    seed: w.seed,
    anchor: w.anchor,
    from,
    to,
    profile,
    patients,
    bookings,
    freeNumbers: loadFreeNumbers(db, held, profile.phone),
    takenAddresses,
    teams: listTeams(db).map((t) => ({ key: t.key, staff_ids: t.members.map((m) => m.staff_id) })),
    scenarios: listScenarios(db)
      .filter((s) => s.enabled)
      .map((s) => ({ key: s.key, policy: s.policy, team_key: s.team_key })),
    workflows: listWorkflows(db)
      .filter((wf) => wf.status !== 'archived')
      .map((wf) => ({ id: wf.id, key: wf.key, kind: wf.kind, version: wf.version })),
  };
}
