import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PAYER_PORTAL_TOOLS } from '../../integrations/contracts/payerPortal.js';
import type { Appointment, IncompleteNote, Patient } from '../../integrations/contracts/pms.js';
import { setClockForTests } from '../../lib/clock.js';
import { zonedInstant } from '../../lib/time.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { listMockMessages, messagingModule } from '../messaging/module.js';
import { payerModule } from '../payer/module.js';
import { nightModule, vaStateOf } from './module.js';
import { addIncompleteNote } from './notes.js';

const DAY = '2026-11-10'; // a Tuesday
const TZ = 'America/Phoenix';
const at = (time: string, date = DAY): number => zonedInstant(date, time, TZ).getTime();

let clockMs = at('15:00');
const running: RunningMocks[] = [];
const clients: Client[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const c of clients.splice(0)) await c.close();
  for (const r of running.splice(0)) await r.close();
});

async function boot(): Promise<RunningMocks> {
  clockMs = at('15:00');
  setClockForTests(() => clockMs);
  const m = await startMocks({ modules: [dentrixModule, messagingModule, payerModule, nightModule] });
  running.push(m);
  return m;
}

const admin = (m: RunningMocks, path: string, token: string | null = m.adminToken): Promise<Response> =>
  fetch(`${m.url}${path}`, { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {} });
const step = async (m: RunningMocks, time: string): Promise<{ id: string; rule: string }[]> => {
  clockMs = at(time);
  const res = await admin(m, '/admin/night/step');
  expect(res.status).toBe(200);
  return ((await res.json()) as { fired: { id: string; rule: string }[] }).fired;
};

/** The practice texts a number, through the mock provider's send API. */
async function practiceTexts(m: RunningMocks, to: string, body: string): Promise<void> {
  const res = await fetch(`${m.url}/sms/v1/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${m.ctx.secret('MOCK_SMS_API_KEY')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: '+16025550100', to, body }),
  });
  expect(res.status).toBe(202);
}

/** Recall-due English patients with a number, by id: who the practice texts in these tests. */
const recallPatients = (m: RunningMocks): Patient[] =>
  m.store
    .list<Patient>('patient')
    .filter((p) => p.status === 'active' && p.recall_due !== null && p.insurance?.plan_type !== 'va' && p.preferred_language === 'en' && p.phone !== null && !p.phone.endsWith('0199'))
    .slice(0, 12);

describe('the night module', () => {
  it('needs the admin token, and a step before a start is refused', async () => {
    const m = await boot();
    for (const path of ['/admin/night/start', '/admin/night/step']) {
      expect((await admin(m, path, null)).status, `${path} without a token`).toBe(401);
      expect((await admin(m, path, 'not-the-token')).status, `${path} with a wrong token`).toBe(401);
    }
    const early = await admin(m, '/admin/night/step');
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'not_started' });
    expect((await admin(m, '/admin/night/start')).status).toBe(200);
    expect((await admin(m, '/admin/night/step')).status).toBe(200);
  });

  it('a step fires what came due once, answers with ids and rules only, and start forgets the night', async () => {
    const m = await boot();
    await admin(m, '/admin/night/start');
    const recipients = recallPatients(m);
    expect(recipients.length).toBeGreaterThan(5);
    clockMs = at('18:00');
    for (const p of recipients) await practiceTexts(m, p.phone as string, 'A reminder text.');

    // 19 minutes after their texts nothing is due; at 20 the first patient's reply is.
    expect(await step(m, '18:19')).toEqual([]);
    const fired = await step(m, '18:20');
    expect(fired.length).toBeGreaterThan(0);
    for (const f of fired) expect(Object.keys(f).sort()).toEqual(['id', 'rule']);
    // All the patients are English speakers texted at 18:00: three "yes" rules, and "stop" (the fifth) is due at 18:30.
    expect(fired.map((f) => f.rule)).toEqual(['recall_yes_1', 'recall_yes_2', 'recall_yes_3']);
    // Each id is an inbound text in the mock provider from a patient the practice texted, queued for the signed webhook.
    const inbound = listMockMessages(m.ctx, { channel: 'sms' }).filter((x) => x.direction === 'inbound');
    expect(inbound.map((x) => x.id).sort()).toEqual(fired.map((f) => f.id).sort());
    for (const x of inbound) {
      expect(recipients.map((p) => p.phone)).toContain(x.from);
      expect(x.to).toBe('+16025550100');
      expect(x.body).toBe('Yes please, do you have anything next week?');
    }
    expect(new Set(inbound.map((x) => x.from)).size).toBe(inbound.length);

    // Once a night: the same step again fires nothing.
    expect(await step(m, '18:20')).toEqual([]);
    expect(await step(m, '18:25')).toEqual([]);

    // A new night forgets it: the old texts are behind it, so no one has been texted, and at 18:45 the rules text unprompted.
    await admin(m, '/admin/night/start');
    const again = await step(m, '18:45');
    expect(again.map((f) => f.rule)).toContain('recall_yes_1');
    const unprompted = listMockMessages(m.ctx, { channel: 'sms' }).find((x) => x.id === again[0]?.id);
    expect(unprompted?.body).toBe("Hi, I think I'm due for a cleaning. Do you have anything next week?");
  });

  it('the first step leaves one unsigned note on a dentist visit of the first day that had none, once', async () => {
    const m = await boot();
    const before = m.store.list<IncompleteNote>('incomplete_note');
    await admin(m, '/admin/night/start');
    await step(m, '16:30');
    const after = m.store.list<IncompleteNote>('incomplete_note');
    const added = after.filter((n) => !before.some((b) => b.id === n.id));
    expect(added).toHaveLength(1);
    const note = added[0] as IncompleteNote;
    expect(note).toMatchObject({ date: DAY, missing: 'signature' });
    const visit = m.store.get<Appointment>('appointment', note.appointment_id);
    expect(visit).toMatchObject({ date: DAY, patient_id: note.patient_id, provider_id: note.provider_id });
    expect(m.store.get<{ kind: string }>('provider', note.provider_id)).toMatchObject({ kind: 'dentist' });
    // No other visit of the day that day had a note, and none is added later.
    await step(m, '16:45');
    await step(m, '23:00');
    expect(m.store.list<IncompleteNote>('incomplete_note')).toHaveLength(after.length);
  });

  it('reads a VA authorization the way the payer mock will answer, before and after it is asked', async () => {
    const m = await boot();
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${m.url}/mcp/payer-portal`), { requestInit: { headers: { authorization: `Bearer ${m.token('payer_portal')}` } } }),
    );
    clients.push(client);
    const va = m.store.list<Patient>('patient').filter((p) => p.insurance?.plan_type === 'va');
    expect(va.length).toBeGreaterThan(5);
    const statusOf = async (id: string): Promise<string> => {
      const r = await client.callTool({ name: 'get_va_authorization', arguments: { patient_id: id } });
      const parsed = PAYER_PORTAL_TOOLS.get_va_authorization.output.parse(r.structuredContent);
      return parsed.authorization?.status ?? 'none';
    };
    const guessed = va.map((p) => vaStateOf(m.ctx, p.id));
    const asked = await Promise.all(va.map((p) => statusOf(p.id)));
    expect(guessed).toEqual(asked);
    expect(new Set(guessed).size).toBeGreaterThan(1);
    // A week on, a pending one is approved: both sides see the record the payer has stored now.
    clockMs = at('15:00', '2026-11-17');
    const later = await Promise.all(va.map((p) => statusOf(p.id)));
    expect(va.map((p) => vaStateOf(m.ctx, p.id))).toEqual(later);
    expect(later.some((s, i) => asked[i] === 'pending' && s === 'approved')).toBe(true);
  });
});

describe('addIncompleteNote', () => {
  // A cancelled or no-show visit takes no note (the effect refuses it, below).
  const noteable = (a: Appointment): boolean => a.status !== 'cancelled' && a.status !== 'no_show';
  it('adds a note missing its signature for a visit, and refuses an unknown visit or one that has a note', async () => {
    const m = await boot();
    const visit = m.store.list<Appointment>('appointment').find((a) => noteable(a) && !m.store.list<IncompleteNote>('incomplete_note').some((n) => n.appointment_id === a.id)) as Appointment;
    const note = addIncompleteNote(m.ctx, visit.id);
    expect(note).toMatchObject({ appointment_id: visit.id, patient_id: visit.patient_id, provider_id: visit.provider_id, date: visit.date, missing: 'signature' });
    expect(m.store.get('incomplete_note', note.id)).toEqual(note);
    // Dentrix's change log shows it, as it would a note the practice made.
    expect(m.store.changesSince(0, ['incomplete_note']).some((c) => c.id === note.id && c.op === 'create')).toBe(true);
    const countBefore = m.store.list('incomplete_note').length;
    expect(() => addIncompleteNote(m.ctx, visit.id)).toThrow('already has a note');
    expect(() => addIncompleteNote(m.ctx, 'appt_nope')).toThrow('not found');
    expect(m.store.list('incomplete_note')).toHaveLength(countBefore);
    // Its id never meets a generated one, and a second note takes the next number.
    const other = m.store.list<Appointment>('appointment').find((a) => noteable(a) && a.id !== visit.id && !m.store.list<IncompleteNote>('incomplete_note').some((n) => n.appointment_id === a.id)) as Appointment;
    expect(addIncompleteNote(m.ctx, other.id).id).not.toBe(note.id);
  });

  const noteless = (m: RunningMocks): Appointment[] =>
    m.store.list<Appointment>('appointment').filter((a) => !m.store.list<IncompleteNote>('incomplete_note').some((n) => n.appointment_id === a.id));

  it('completes a scheduled or confirmed visit before it leaves the note on it', async () => {
    const m = await boot();
    const visit = noteless(m).find((a) => a.status === 'confirmed' || a.status === 'scheduled') as Appointment;
    expect(visit).toBeDefined();
    m.store.put('appointment', visit.id, { ...visit, status: 'confirmed' });
    const note = addIncompleteNote(m.ctx, visit.id);
    expect(m.store.get<Appointment>('appointment', visit.id)).toMatchObject({ status: 'completed' });
    expect(m.store.list<IncompleteNote>('incomplete_note').filter((n) => n.appointment_id === visit.id)).toEqual([note]);
  });

  it('keeps a completed visit completed', async () => {
    const m = await boot();
    const visit = noteless(m)[0] as Appointment;
    m.store.put('appointment', visit.id, { ...visit, status: 'completed' });
    addIncompleteNote(m.ctx, visit.id);
    expect(m.store.get<Appointment>('appointment', visit.id)).toMatchObject({ status: 'completed' });
  });

  it('refuses a cancelled or no-show visit, leaving no note and its status unchanged', async () => {
    const m = await boot();
    const [first, second] = noteless(m) as [Appointment, Appointment];
    for (const [visit, status] of [[first, 'cancelled'], [second, 'no_show']] as const) {
      m.store.put('appointment', visit.id, { ...visit, status });
      const notesBefore = m.store.list('incomplete_note').length;
      expect(() => addIncompleteNote(m.ctx, visit.id)).toThrow('cannot');
      expect(m.store.list('incomplete_note')).toHaveLength(notesBefore);
      expect(m.store.get<Appointment>('appointment', visit.id)).toMatchObject({ status });
    }
  });
});
