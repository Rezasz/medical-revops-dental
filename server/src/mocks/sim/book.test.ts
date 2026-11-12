import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { Appointment, DentrixDataset, PmsChange } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { addDays, weekdayOf } from '../../lib/time.js';
import { generateDentrixDataset } from '../dentrix/generate.js';
import { dentrixModule } from '../dentrix/module.js';
import { signIncompleteNote } from '../dentrix/write.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { MockToolError } from '../mcp.js';
import { bookDay } from './book.js';

const TZ = 'America/Phoenix';
const SEED = 20261110;
const TODAY = '2026-11-10'; // a Tuesday
const MONDAY = '2026-11-09'; // inside FD-8's window, in the past
const WEDNESDAY = '2026-11-11';
const ds: DentrixDataset = generateDentrixDataset({ seed: SEED, today: TODAY });

/** Practice time (UTC-7 all year) as an instant. */
const phoenix = (date: string, time: string): Date => new Date(`${date}T${time}:00-07:00`);
const docsOf = (d: DentrixDataset = ds) => ({ blocks: d.blocks, appointments: d.appointments, patients: d.patients, providers: d.providers, notes: d.incomplete_notes });
const must = <T>(v: T | null | undefined): T => {
  if (v === undefined || v === null) throw new Error('unexpected missing value');
  return v;
};
const day = (date: string, at: Date = phoenix(TODAY, '10:00'), d: DentrixDataset = ds) => bookDay(docsOf(d), date, at, TZ);

const DENTIST = 'prov_ashtiani';
const HYGIENIST = 'prov_sales';

describe('bookDay', () => {
  it("a day lists each provider's blocks and appointments in time order", () => {
    const view = day(MONDAY);
    expect(view.date).toBe(MONDAY);
    expect(view.now_local).toBeNull(); // not today
    // The names are the dataset's own (the mock's providers), not typed here.
    const named = (id: string): string => must(ds.providers.find((p) => p.id === id)).name;
    expect(view.providers.map((p) => [p.id, p.name, p.kind])).toEqual([
      [DENTIST, named(DENTIST), 'dentist'],
      [HYGIENIST, named(HYGIENIST), 'hygienist'],
    ]);

    // FD-8's template: the dentist's six blocks and the hygienist's three.
    const [doctor, hygienist] = [must(view.providers[0]), must(view.providers[1])];
    expect(doctor.blocks.map((b) => [b.start, b.end, b.kind, b.hold_until])).toEqual([
      ['08:00', '10:00', 'major_production', null],
      ['10:00', '11:00', 'restorative', null],
      ['11:00', '12:00', 'emergency_reserve', '13:00'],
      ['12:00', '13:00', 'lunch', null],
      ['13:00', '15:00', 'major_production', null],
      ['15:00', '16:00', 'emergency_reserve', '13:00'],
    ]);
    expect(hygienist.blocks.map((b) => [b.start, b.end, b.kind])).toEqual([
      ['07:30', '12:00', 'hygiene'],
      ['12:00', '13:00', 'lunch'],
      ['13:00', '16:30', 'hygiene'],
    ]);

    for (const provider of view.providers) {
      const wanted = ds.appointments.filter((a) => a.date === MONDAY && a.provider_id === provider.id);
      expect(wanted.length).toBeGreaterThan(0);
      expect(provider.appointments.map((a) => a.id).sort()).toEqual(wanted.map((a) => a.id).sort());
      const starts = provider.appointments.map((a) => a.start);
      expect(starts).toEqual([...starts].sort());
      expect(provider.blocks.map((b) => b.start)).toEqual(provider.blocks.map((b) => b.start).sort());
    }

    // An appointment shows its patient's name, type, status and times.
    const sample = must(must(view.providers[0]).appointments[0]);
    const source = must(ds.appointments.find((a) => a.id === sample.id));
    const patient = must(ds.patients.find((p) => p.id === source.patient_id));
    expect(sample).toEqual({
      id: source.id,
      start: source.start,
      end: source.end,
      type: source.type,
      patient_name: `${patient.first_name} ${patient.last_name}`,
      status: source.status,
      booked_by: source.booked_by,
    });
  });

  it('held reserves show their release, and release at hold_until', () => {
    const reserves = (view: ReturnType<typeof day>) => must(view.providers[0]).blocks.filter((b) => b.kind === 'emergency_reserve');
    const states = (view: ReturnType<typeof day>) => view.providers.flatMap((p) => p.blocks).map((b) => [b.kind, b.held] as const);

    const before = day(TODAY, phoenix(TODAY, '12:59'));
    expect(before.now_local).toBe('12:59');
    expect(reserves(before).map((b) => [b.hold_until, b.held])).toEqual([['13:00', true], ['13:00', true]]);

    const at = day(TODAY, phoenix(TODAY, '13:00'));
    expect(at.now_local).toBe('13:00');
    expect(reserves(at).map((b) => [b.hold_until, b.held])).toEqual([['13:00', false], ['13:00', false]]);

    // Only reserves are ever held.
    expect(states(before).filter(([, held]) => held).map(([kind]) => kind)).toEqual(['emergency_reserve', 'emergency_reserve']);

    // A later day keeps its reserves for emergencies all day, whatever the hour today.
    const later = day(WEDNESDAY, phoenix(TODAY, '14:00'));
    expect(later.now_local).toBeNull();
    expect(reserves(later).map((b) => b.held)).toEqual([true, true]);
    // An earlier day is past.
    expect(reserves(day(MONDAY, phoenix(TODAY, '09:00'))).map((b) => b.held)).toEqual([false, false]);
  });

  it('assistant and online bookings are tagged', () => {
    const mondays = ds.appointments.filter((a) => a.date === MONDAY && a.provider_id === DENTIST);
    const [a, b, c] = [must(mondays[0]), must(mondays[1]), must(mondays[2])];
    const tag = (x: Appointment, booked_by: Appointment['booked_by']): Appointment => ({ ...x, booked_by });
    expect(day(MONDAY).providers).toHaveLength(2);
    const changed = { ...ds, appointments: ds.appointments.map((x) => (x.id === a.id ? tag(x, 'assistant') : x.id === b.id ? tag(x, 'online') : x.id === c.id ? tag(x, 'staff') : x)) };
    const seen = Object.fromEntries(must(day(MONDAY, phoenix(TODAY, '10:00'), changed).providers[0]).appointments.map((x) => [x.id, x.booked_by]));
    expect(seen[a.id]).toBe('assistant');
    expect(seen[b.id]).toBe('online');
    expect(seen[c.id]).toBe('staff');

    // A cancelled visit stays on the page, with its status, so it can be struck through.
    const cancelled = { ...ds, appointments: ds.appointments.map((x) => (x.id === a.id ? { ...x, status: 'cancelled' as const } : x)) };
    const kept = must(day(MONDAY, phoenix(TODAY, '10:00'), cancelled).providers[0]).appointments.find((x) => x.id === a.id);
    expect(kept?.status).toBe('cancelled');
  });

  it("a past date outside the window shows the template's blocks, and a weekend shows its visits without blocks", () => {
    const inWindow = day(MONDAY);
    const shape = (view: ReturnType<typeof day>) => view.providers.map((p) => p.blocks.map((b) => [b.start, b.end, b.kind, b.hold_until, b.held]));

    // A Tuesday months back: visit history exists, blocks do not (blocks cover the window only).
    const old = '2026-03-03';
    expect(weekdayOf(old)).toBe('tue');
    expect(ds.blocks.some((b) => b.date === old)).toBe(false);
    const past = day(old);
    expect(shape(past)).toEqual(shape(inWindow).map((rows) => rows.map((r) => [...r.slice(0, 4), false])));
    expect(past.providers.flatMap((p) => p.blocks).every((b) => !b.held)).toBe(true);
    const oldVisits = ds.appointments.filter((a) => a.date === old);
    expect(oldVisits.length).toBeGreaterThan(0);
    expect(past.providers.flatMap((p) => p.appointments).map((a) => a.id).sort()).toEqual(oldVisits.map((a) => a.id).sort());

    // The same weekday far ahead gets the template too, with its reserves held; its block ids differ per day.
    const ahead = day(addDays(TODAY, 56));
    expect(weekdayOf(addDays(TODAY, 56))).toBe('tue');
    expect(must(ahead.providers[0]).blocks.filter((b) => b.held)).toHaveLength(2);
    const ids = [...past.providers, ...ahead.providers].flatMap((p) => p.blocks.map((b) => b.id));
    expect(new Set(ids).size).toBe(ids.length);

    // A weekend: completed visits from history, no blocks.
    const weekend = must(ds.appointments.find((a) => weekdayOf(a.date) === 'sun' || weekdayOf(a.date) === 'sat')).date;
    const closed = day(weekend);
    expect(closed.providers.flatMap((p) => p.blocks)).toEqual([]);
    expect(closed.providers.flatMap((p) => p.appointments).length).toBe(ds.appointments.filter((a) => a.date === weekend).length);
    expect(closed.providers.map((p) => p.id)).toEqual([DENTIST, HYGIENIST]); // the columns stay

    // A weekend inside the window is closed as well.
    const saturday = addDays(TODAY, 4);
    expect(weekdayOf(saturday)).toBe('sat');
    expect(day(saturday).providers.flatMap((p) => p.blocks)).toEqual([]);
  });

  it('lists the notes still incomplete as of the day, with the patient and what is missing', () => {
    const notes = ds.incomplete_notes;
    expect(notes.length).toBeGreaterThan(0);
    const view = day(TODAY);
    expect(view.incomplete_notes.map((n) => n.id)).toEqual(notes.map((n) => n.id));
    const first = must(notes[0]);
    const patient = must(ds.patients.find((p) => p.id === first.patient_id));
    expect(view.incomplete_notes[0]).toEqual({
      id: first.id,
      provider_id: first.provider_id,
      patient_name: `${patient.first_name} ${patient.last_name}`,
      appointment_date: first.date,
      kind: first.missing,
    });
    // A day before the note's visit has not got it yet.
    const early = day(addDays(first.date, -1));
    expect(early.incomplete_notes.map((n) => n.id)).not.toContain(first.id);
    // An empty store is an empty book, not a crash.
    expect(bookDay({ blocks: [], appointments: [], patients: [], providers: [], notes: [] }, TODAY, phoenix(TODAY, '10:00'), TZ)).toEqual({
      date: TODAY,
      now_local: '10:00',
      providers: [],
      incomplete_notes: [],
    });
  });
});

// ------------------------------------------------------------------------------------------------ signing

const running: RunningMocks[] = [];
const clients: Client[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
});

describe('signIncompleteNote', () => {
  it('signing a note removes it from list_incomplete_notes and logs the change', async () => {
    setClockForTests(() => phoenix(TODAY, '10:00').getTime());
    const m = await startMocks({ modules: [dentrixModule], seed: SEED });
    running.push(m);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/dentrix`), { requestInit: { headers: { authorization: `Bearer ${m.token('dentrix')}` } } }),
    );
    clients.push(client);
    const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, `${name} answered with ${JSON.stringify(result.structuredContent)}`).toBeFalsy();
      return result.structuredContent as T;
    };
    const listNotes = async () => (await call<{ notes: { id: string }[] }>('list_incomplete_notes', {})).notes.map((n) => n.id);
    const changes = (since: number) => call<{ changes: PmsChange[]; last_seq: number }>('list_changes', { since, kinds: ['incomplete_note'] });

    const before = await listNotes();
    const target = must(ds.incomplete_notes[1]);
    expect(before).toContain(target.id);
    const mark = (await changes(0)).last_seq;

    signIncompleteNote(m.ctx, target.id);

    const after = await listNotes();
    expect(after).toEqual(before.filter((id) => id !== target.id));
    const logged = await changes(mark);
    expect(logged.changes).toHaveLength(1);
    expect(logged.changes[0]).toMatchObject({ kind: 'incomplete_note', id: target.id, op: 'delete', patient_id: target.patient_id });

    // Signing it again, or signing a note that was never there, is a coded refusal and writes nothing.
    const head = (await changes(0)).last_seq;
    for (const id of [target.id, 'note_nope']) {
      expect(() => signIncompleteNote(m.ctx, id)).toThrow(MockToolError);
      expect(() => signIncompleteNote(m.ctx, id)).toThrow(expect.objectContaining({ code: 'not_found' }));
    }
    expect((await changes(0)).last_seq).toBe(head);
  });
});
