import type { Appointment, BlockKind, IncompleteNote, LocalDate, LocalTime, Patient, Provider, ScheduleBlock } from '../../integrations/contracts/pms.js';
import { localParts, weekdayOf } from '../../lib/time.js';

// The day view of the Dentrix appointment book: pure over the store's documents, so a test needs no server.

export interface BookBlock {
  id: string;
  start: LocalTime;
  end: LocalTime;
  kind: BlockKind;
  hold_until: LocalTime | null;
  /** A reserve kept for emergencies: today before `hold_until`, or any later day. */
  held: boolean;
}

export interface BookAppointment {
  id: string;
  start: LocalTime;
  end: LocalTime;
  type: Appointment['type'];
  patient_name: string;
  status: Appointment['status'];
  booked_by: Appointment['booked_by'];
}

export interface BookDay {
  date: LocalDate;
  /** Practice time now, when `date` is today; the page draws its "now" line from it. */
  now_local: LocalTime | null;
  providers: { id: string; name: string; kind: Provider['kind']; blocks: BookBlock[]; appointments: BookAppointment[] }[];
  /** Notes still unsigned as of `date`: those of visits on or before it. */
  incomplete_notes: { id: string; provider_id: string; patient_name: string; appointment_date: LocalDate; kind: IncompleteNote['missing'] }[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A name for the page only: these are fictional patients, and logs never see it. */
function nameOf(patients: ReadonlyMap<string, Patient>, id: string): string {
  const p = patients.get(id);
  return p ? `${p.first_name} ${p.last_name}` : 'Unknown patient';
}

/**
 * The blocks of a day. Blocks are stored only for FD-8's window around today; every open day of the window has the
 * same template, so a date outside it takes the blocks of any stored day with its weekday, moved to the date. A closed
 * day (a weekday nothing is stored for) has none.
 */
function blocksOn(blocks: readonly ScheduleBlock[], date: LocalDate): ScheduleBlock[] {
  const own = blocks.filter((b) => b.date === date);
  if (own.length > 0) return own;
  const weekday = weekdayOf(date);
  const model = blocks.find((b) => weekdayOf(b.date) === weekday);
  if (!model) return [];
  return blocks.filter((b) => b.date === model.date).map((b) => ({ ...b, id: `${b.id}@${date}`, date }));
}

export function bookDay(
  docs: { blocks: readonly ScheduleBlock[]; appointments: readonly Appointment[]; patients: readonly Patient[]; providers: readonly Provider[]; notes: readonly IncompleteNote[] },
  date: LocalDate,
  now: Date,
  tz: string,
): BookDay {
  const here = localParts(now, tz);
  const patients = new Map(docs.patients.map((p) => [p.id, p]));
  const blocks = blocksOn(docs.blocks, date);
  const held = (b: ScheduleBlock): boolean =>
    b.kind === 'emergency_reserve' && b.hold_until !== null && (date > here.date || (date === here.date && here.time < b.hold_until));

  return {
    date,
    now_local: date === here.date ? here.time : null,
    providers: [...docs.providers]
      .sort((a, b) => cmp(a.id, b.id))
      .map((provider) => ({
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        blocks: blocks
          .filter((b) => b.provider_id === provider.id)
          .sort((a, b) => cmp(a.start, b.start) || cmp(a.id, b.id))
          .map((b) => ({ id: b.id, start: b.start, end: b.end, kind: b.kind, hold_until: b.hold_until, held: held(b) })),
        appointments: docs.appointments
          .filter((a) => a.date === date && a.provider_id === provider.id)
          .sort((a, b) => cmp(a.start, b.start) || cmp(a.id, b.id))
          .map((a) => ({
            id: a.id,
            start: a.start,
            end: a.end,
            type: a.type,
            patient_name: nameOf(patients, a.patient_id),
            status: a.status,
            booked_by: a.booked_by,
          })),
      })),
    incomplete_notes: docs.notes
      .filter((n) => n.date <= date)
      .sort((a, b) => cmp(a.date, b.date) || cmp(a.id, b.id))
      .map((n) => ({ id: n.id, provider_id: n.provider_id, patient_name: nameOf(patients, n.patient_id), appointment_date: n.date, kind: n.missing })),
  };
}
