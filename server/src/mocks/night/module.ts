import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Appointment, IncompleteNote, Patient, Practice, Provider, TreatmentPlan } from '../../integrations/contracts/pms.js';
import { now, nowIso, nowMs } from '../../lib/clock.js';
import { localParts } from '../../lib/time.js';
import type { MockContext, MockModule } from '../app.js';
import { addBusinessDays } from '../businessTime.js';
import { bearerGuard } from '../mcp.js';
import { listMockMessages } from '../messaging/outbox.js';
import { simulateInboundSms } from '../messaging/sms.js';
import { addIncompleteNote } from './notes.js';
import { dueEffects, dueReplies, ruleOf, type NightContext, type NightMessage, type VaState } from './script.js';

// Play the night's two admin routes (FD-48): the app starts a night, then asks for a step at each quarter hour of demo
// time. A step reads the mocks' own store, fires the replies that came due through the same path as
// POST /admin/messaging/sms (the messaging module's delivery step signs and posts them, within its own poll), applies
// the night's effects, and answers with `{ id, rule }` for each text only. What fired lives in the store, so a
// restart of the mocks does not repeat a rule and `start` forgets the last night's.

const STATE_KIND = 'night';
const STATE_ID = 'state';

interface NightState {
  /** Texts up to this sequence number belong to an earlier night. */
  from_seq: number;
  first_day: string | null;
  fired: string[];
}

const readState = (ctx: MockContext): NightState | null => ctx.store.get<NightState>(STATE_KIND, STATE_ID);

/** The payer mock's own draw (payer/module.ts `hash`): 70% approved, 15% pending, 15% expired, from the seed and the patient. */
function bucketOf(ctx: MockContext, patientId: string): 'approved' | 'pending' | 'expired' {
  const n = createHash('sha256').update(`${ctx.env.MOCKS_SEED}:va-bucket:${patientId}`).digest().readUInt32BE(0) % 100;
  return n < 70 ? 'approved' : n < 85 ? 'pending' : 'expired';
}

/**
 * What the payer mock holds for a VA patient's authorization, read without calling it (the app never reaches it from
 * here, and the payer mock creates its record on the first question): its record when it has made one, else the
 * draw it will make. A pending one is approved three business days after it is first seen (the payer's own rule).
 */
export function vaStateOf(ctx: MockContext, patientId: string): VaState {
  const stored = ctx.store.get<{ bucket: 'approved' | 'pending' | 'expired'; first_seen: string }>('va_authorization', `vaauth_${patientId}`);
  const bucket = stored?.bucket ?? bucketOf(ctx, patientId);
  if (bucket !== 'pending') return bucket;
  const seen = new Date(stored?.first_seen ?? nowIso());
  return nowMs() < addBusinessDays(seen, 3, ctx.env.MOCKS_TIME_ZONE).getTime() ? 'pending' : 'approved';
}

function messagesSince(ctx: MockContext, fromSeq: number): NightMessage[] {
  return listMockMessages(ctx, { channel: 'sms' })
    .filter((m) => m.seq > fromSeq)
    .sort((a, b) => a.seq - b.seq)
    .map((m) => ({ seq: m.seq, direction: m.direction, party: m.direction === 'outbound' ? m.to : m.from, at: new Date(m.at), status: m.status, client_ref: m.client_ref }));
}

function contextOf(ctx: MockContext, state: NightState, firstDay: string, recallRefs: ReadonlySet<string>): NightContext {
  const practice = ctx.store.get<Practice>('practice', 'practice');
  if (!practice) throw new Error('the mock practice is not seeded');
  const patients = ctx.store.list<Patient>('patient');
  const isVa = new Set(patients.filter((p) => p.insurance?.plan_type === 'va').map((p) => p.id));
  return {
    now: now(),
    tz: ctx.env.MOCKS_TIME_ZONE,
    practice_phone: practice.phone,
    first_day: firstDay,
    patients,
    appointments: ctx.store.list<Appointment>('appointment'),
    plans: ctx.store.list<TreatmentPlan>('treatment_plan'),
    notes: ctx.store.list<IncompleteNote>('incomplete_note'),
    providers: ctx.store.list<Provider>('provider'),
    messages: messagesSince(ctx, state.from_seq),
    recall_refs: recallRefs,
    va: (id) => (isVa.has(id) ? vaStateOf(ctx, id) : null),
    fired: new Set(state.fired),
  };
}

const EMPTY = z.object({}).optional();
// The app's refs for the texts that were Recall's (`send_<send_log id>`, gate.ts); no body is an empty list.
const STEP_BODY = z.object({ recall_refs: z.array(z.string().regex(/^send_[0-9]{1,15}$/)).max(5000).default([]) }).optional();

export const nightModule: MockModule = {
  name: 'night',
  async register(app, ctx) {
    await app.register(async (admin) => {
      admin.addHook('onRequest', bearerGuard(ctx.env.MOCKS_ADMIN_TOKEN));

      admin.post('/admin/night/start', async (req, reply) => {
        if (!EMPTY.safeParse(req.body ?? undefined).success) return reply.code(400).send({ error: 'bad_request' });
        const newest = listMockMessages(ctx, { channel: 'sms' })[0];
        ctx.store.put<NightState>(STATE_KIND, STATE_ID, { from_seq: newest?.seq ?? 0, first_day: null, fired: [] });
        return { ok: true };
      });

      admin.post('/admin/night/step', async (req, reply) => {
        const body = STEP_BODY.safeParse(req.body ?? undefined);
        if (!body.success) return reply.code(400).send({ error: 'bad_request' });
        const state = readState(ctx);
        if (!state) return reply.code(409).send({ error: 'not_started' });
        const firstDay = state.first_day ?? localParts(now(), ctx.env.MOCKS_TIME_ZONE).date;
        const view = contextOf(ctx, state, firstDay, new Set(body.data?.recall_refs));
        const fired = new Set(state.fired);
        const effects = dueEffects(view, fired);
        const replies = dueReplies(view, fired);
        const sent: { id: string; rule: string }[] = [];
        // One transaction: a step either fires and remembers it, or does neither.
        ctx.store.transaction(() => {
          for (const e of effects) {
            addIncompleteNote(ctx, e.appointment_id);
            fired.add(e.key);
          }
          for (const r of replies) {
            const { id } = simulateInboundSms(ctx, { from: r.from, to: r.to, body: r.body });
            fired.add(r.key);
            sent.push({ id, rule: ruleOf(r.key) });
          }
          ctx.store.put<NightState>(STATE_KIND, STATE_ID, { ...state, first_day: firstDay, fired: [...fired] });
        });
        return { fired: sent };
      });
    });
  },
};
