import type { Appointment, IncompleteNote } from '../../integrations/contracts/pms.js';
import { nowIso } from '../../lib/clock.js';
import type { MockContext } from '../app.js';

/**
 * The night's `day_close` effect: the visit's note is left missing its signature, in Dentrix's own store kind
 * (`incomplete_note`, the one `signIncompleteNote` removes from), so `list_incomplete_notes` and the change log show
 * it. FD-50 owns dentrix/write.ts, so the effect lives here.
 *
 * A note belongs to a finished visit, and the night's script may pick one Dentrix still holds as scheduled or
 * confirmed (the day's visits are held at closing), so such a visit is marked completed in the same transaction. A
 * completed one stays as it is. Throws on an unknown visit, on a cancelled or no-show one and on a visit that
 * already has a note; each time nothing is written.
 */
export function addIncompleteNote(ctx: MockContext, appointmentId: string): IncompleteNote {
  return ctx.store.transaction(() => {
    const visit = ctx.store.get<Appointment>('appointment', appointmentId);
    if (!visit) throw new Error('appointment not found');
    if (visit.status === 'cancelled' || visit.status === 'no_show') throw new Error('the visit cannot have a note');
    if (ctx.store.list<IncompleteNote>('incomplete_note').some((n) => n.appointment_id === appointmentId)) throw new Error('the visit already has a note');
    if (visit.status !== 'completed') ctx.store.put('appointment', visit.id, { ...visit, status: 'completed', updated_at: nowIso() });
    // The counter kind write.ts keeps its ids in: `note_n00001`, apart from the generated `note_001`.
    const next = (ctx.store.get<{ n: number }>('counter', 'note_n')?.n ?? 0) + 1;
    ctx.store.put('counter', 'note_n', { n: next });
    const note: IncompleteNote = {
      id: `note_n${String(next).padStart(5, '0')}`,
      appointment_id: visit.id,
      patient_id: visit.patient_id,
      provider_id: visit.provider_id,
      date: visit.date,
      missing: 'signature',
    };
    ctx.store.put('incomplete_note', note.id, note);
    return note;
  });
}
