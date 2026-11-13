import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, freezeClock, makeDeps, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { actionsIn, getScenario, upsertScenario } from '../assistant/scenarios.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { getAssistantSettings, humanFirstName } from '../assistant/settings.js';
import type { ActionResult, EventRow } from '../contracts.js';
import { getConversation, listEvents, openOperationsItem, recordInbound, updateConversation } from '../conversations/core.js';
import type { Db } from '../db/core.js';
import { eventText, nameLookup } from '../inbox/timeline.js';
import { ATLANTIC_SCENARIOS, seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { FEAR_TEXT } from '../treatment/texts.js';
import { upgradeTreatmentScenario } from '../treatment/reasons.js';
import { getRun, startRun } from '../workflows/runs.js';
import { insertWorkflow } from '../workflows/store.js';
import { testCadence } from '../../test/helpers.js';
import { actionNamed, actionsFor, ACTIONS } from './catalog.js';
import { runAction } from './run.js';

// Tuesday 2026-11-10 10:00 in Phoenix.
const NOW_ISO = '2026-11-10T17:00:00.000Z';
const TODAY = '2026-11-10';
const plusDays = (n: number): string => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.reverse()) c();
  cleanups = [];
});

interface Rig {
  deps: TestDeps;
  tmp: TmpDb;
  db: Db;
  wfId: number;
}

function rig(): Rig {
  cleanups.push(freezeClock(NOW_ISO));
  const { deps, tmp } = makeDeps();
  cleanups.push(() => tmp.cleanup());
  seedAtlanticSetup(tmp.db);
  const wf = insertWorkflow(
    tmp.db,
    { key: 'treatment_followup', name: 'Treatment follow-up', description: '', pattern: 'cadence', kind: 'treatment', status: 'on', seeded: true, banner: null },
    testCadence({ audience: { key: 'treatment_unscheduled', params: {} }, exit_on: ['treatment_scheduled'] }),
    { kind: 'system' },
  );
  return { deps, tmp, db: tmp.db, wfId: wf.id };
}

let seq = 0;
/** An invented patient with an open plan and an active treatment run on it; `thread` is their verified SMS conversation. */
function patientWithPlan(r: Rig, id: string, o: { language?: 'en' | 'es'; run?: boolean; plan?: boolean } = {}): { id: string; plan: string; run: number | null; thread: number } {
  seq += 1;
  const phone = `+160255502${String(seq).padStart(2, '0')}`;
  addCrmPatient(r.db, { id, first_name: 'Quill', phone, preferred_language: o.language ?? 'en' });
  const plan = `plan_${id}`;
  if (o.plan !== false) {
    r.db
      .prepare('INSERT INTO crm_treatment_plans (id, patient_id, created_on, status, items, synced_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(plan, id, '2026-11-01', 'open', JSON.stringify([{ id: `${id}_1`, cdt_code: 'D2740', description: 'Crown', tooth: '8', priority: 'A', fee_cents: 100000, status: 'proposed' }]), NOW_ISO);
  }
  const run =
    o.run === false || o.plan === false
      ? null
      : startRun(
          r.db,
          r.wfId,
          'patient',
          { subject_id: id, patient_id: id, conversation_id: null, audience_ref: `plan:${plan}`, anchor: '2026-11-01', rank: 0, first_name: 'Quill', language: o.language ?? 'en' },
          { step_id: 's2', due_at: new Date('2026-11-12T17:00:00.000Z'), passed_offset: 0 },
          new Date(NOW_ISO),
        );
  const thread = recordInbound(r.db, { channel: 'sms', address: phone, body: 'Hello' }).conversation.id;
  updateConversation(r.db, thread, { patient_id: id, identity: 'verified' }, { kind: 'system' });
  return { id, plan, run, thread };
}

const assistant = { actor: { kind: 'assistant' as const }, dryRun: false };
const call = (r: Rig, thread: number, input: unknown, dryRun = false) => runAction(r.deps, thread, 'record_treatment_reason', input, { ...assistant, dryRun });
const codeOf = (res: ActionResult): string => (res.ok ? 'ok' : res.error);
const reasonRows = (db: Db) => db.prepare('SELECT patient_id, plan_id, reason, follow_up_on, source, actor_kind, conversation_id, run_id FROM treatment_reasons ORDER BY id').all();

describe('the record_treatment_reason action', () => {
  it('is one write in the catalog, for verified patient conversations only', () => {
    expect(ACTIONS.record_treatment_reason).toBeDefined();
    expect(actionNamed('record_treatment_reason')).toMatchObject({ kind: 'write', name: 'record_treatment_reason' });
    const def = actionNamed('record_treatment_reason')!;
    expect(def.allowed({ tier: 'verified', channel: 'phone', kind: 'patient' })).toBe(true);
    expect(def.allowed({ tier: 'verified', channel: 'other', kind: 'patient' })).toBe(true);
    expect(def.allowed({ tier: 'unverified', channel: 'phone', kind: 'patient' })).toBe(false);
    expect(def.allowed({ tier: 'unknown', channel: 'phone', kind: 'patient' })).toBe(false);
    expect(def.allowed({ tier: 'verified', channel: 'phone', kind: 'operations' })).toBe(false);
    // The model is offered it with the reasons spelled out, and no patient or plan id to name.
    const r = rig();
    const p = patientWithPlan(r, 'p_offer');
    const offered = actionsFor(getConversation(r.db, p.thread)!).find((a) => a.name === 'record_treatment_reason');
    const schema = offered?.input_schema as { properties: Record<string, { enum?: string[] }>; required?: string[] };
    expect(Object.keys(schema.properties).sort()).toEqual(['follow_up_on', 'reason']);
    expect(schema.properties.reason?.enum).toEqual(['cost', 'fear', 'timing', 'insurance', 'spouse', 'wait', 'second_opinion']);
    expect(schema.required).toEqual(['reason']);
  });

  it('verified patients only, on the conversation\'s own patient', async () => {
    const r = rig();
    const mine = patientWithPlan(r, 'p_mine');
    const other = patientWithPlan(r, 'p_other');
    // Not verified, or not a patient's thread: refused before anything is written.
    updateConversation(r.db, mine.thread, { identity: 'unverified' }, { kind: 'system' });
    expect(codeOf(await call(r, mine.thread, { reason: 'cost' }))).toBe('needs_dob');
    updateConversation(r.db, mine.thread, { identity: 'unknown' }, { kind: 'system' });
    expect(codeOf(await call(r, mine.thread, { reason: 'cost' }))).toBe('identity_required');
    const item = openOperationsItem(r.db, { ops_type: 'treatment_reason', ops_ref: 'treason:ops', title: 'x', payload: {} }, { kind: 'system' }).conversation.id;
    expect(codeOf(await call(r, item, { reason: 'cost' }))).toBe('not_allowed');
    expect(reasonRows(r.db)).toEqual([]);
    updateConversation(r.db, mine.thread, { identity: 'verified' }, { kind: 'system' });

    // The model names no patient and no plan: the keys are refused.
    expect(codeOf(await call(r, mine.thread, { reason: 'cost', plan_id: other.plan }))).toBe('invalid');
    expect(codeOf(await call(r, mine.thread, { reason: 'cost', patient_id: other.id }))).toBe('invalid');
    expect(codeOf(await call(r, mine.thread, { reason: 'no_response' }))).toBe('invalid');
    expect(codeOf(await call(r, mine.thread, { reason: 'cost', extra: 1 }))).toBe('invalid');
    expect(reasonRows(r.db)).toEqual([]);

    // The reason is on this conversation's patient, their plan and their run; the other patient's run is untouched.
    const ok = await call(r, mine.thread, { reason: 'cost' });
    expect(ok).toMatchObject({ ok: true, value: { reason: 'cost', next: 'billing_task' } });
    expect(reasonRows(r.db)).toEqual([{ patient_id: 'p_mine', plan_id: mine.plan, reason: 'cost', follow_up_on: null, source: 'assistant', actor_kind: 'assistant', conversation_id: mine.thread, run_id: mine.run }]);
    expect(getRun(r.db, mine.run as number)).toMatchObject({ state: 'exited', exit_reason: 'handed_off' });
    expect(getRun(r.db, other.run as number)?.state).toBe('active');
    expect(listEvents(r.db, mine.thread).filter((e) => e.type === 'treatment_reason').map((e) => [e.detail, e.actor_kind])).toEqual([[{ reason: 'cost' }, 'assistant']]);

    // A verified patient with no plan of their own has none: another patient's plan is never the answer.
    const planless = patientWithPlan(r, 'p_planless', { plan: false });
    const none = await call(r, planless.thread, { reason: 'cost' });
    expect(none).toEqual({ ok: false, error: 'not_found', hint: 'Hand off to the front office.', trace: expect.anything() });
    expect(reasonRows(r.db)).toHaveLength(1);
    expect(getRun(r.db, other.run as number)?.state).toBe('active');
  });

  it('dry-run writes nothing', async () => {
    const r = rig();
    const p = patientWithPlan(r, 'p_dry');
    const before = { run: getRun(r.db, p.run as number), events: r.db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get(), convs: r.db.prepare('SELECT COUNT(*) FROM conversations').pluck().get() };
    for (const input of [{ reason: 'cost' }, { reason: 'fear' }, { reason: 'timing' }, { reason: 'insurance' }, { reason: 'spouse', follow_up_on: plusDays(5) }, { reason: 'wait', follow_up_on: plusDays(60) }, { reason: 'second_opinion' }]) {
      const res = await call(r, p.thread, input, true);
      expect(res, input.reason).toMatchObject({ ok: true, value: { reason: input.reason, dry_run: true } });
    }
    expect(reasonRows(r.db)).toEqual([]);
    expect(r.db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get()).toBe(before.events);
    expect(r.db.prepare('SELECT COUNT(*) FROM conversations').pluck().get()).toBe(before.convs);
    expect(getRun(r.db, p.run as number)).toEqual(before.run);
    // It validates as a real run does.
    expect(await call(r, p.thread, { reason: 'spouse' }, true)).toMatchObject({ ok: false, error: 'invalid' });
    const planless = patientWithPlan(r, 'p_dry_none', { plan: false });
    expect(await call(r, planless.thread, { reason: 'cost' }, true)).toMatchObject({ ok: false, error: 'not_found' });
  });

  it('family and wait ask for the date first, within 90 and 365 days', async () => {
    const r = rig();
    const p = patientWithPlan(r, 'p_date');
    const hint = 'Ask which date to follow up on.';
    for (const [reason, date] of [['spouse', undefined], ['spouse', plusDays(91)], ['spouse', TODAY], ['spouse', 'Friday'], ['wait', undefined], ['wait', plusDays(366)]] as const) {
      expect(await call(r, p.thread, { reason, ...(date !== undefined ? { follow_up_on: date } : {}) }), `${reason} ${date}`).toMatchObject({ ok: false, error: 'invalid', hint });
    }
    expect(reasonRows(r.db)).toEqual([]);
    const spouse = await call(r, p.thread, { reason: 'spouse', follow_up_on: plusDays(90) });
    expect(spouse).toMatchObject({ ok: true, value: { reason: 'spouse', next: 'defer' } });
    expect(getRun(r.db, p.run as number)).toMatchObject({ state: 'active', next_due_at: `${plusDays(90)}T17:00:00.000Z` });
    expect(await call(r, p.thread, { reason: 'wait', follow_up_on: plusDays(365) })).toMatchObject({ ok: true, value: { next: 'defer' } });
    expect(getRun(r.db, p.run as number)?.next_due_at).toBe(`${plusDays(365)}T17:00:00.000Z`);
    // The date is not in the answer the model reads back, nor in the trace's arguments.
    const traced = await call(r, p.thread, { reason: 'wait', follow_up_on: plusDays(30) });
    expect(JSON.stringify(traced)).not.toContain(plusDays(30));
  });

  it("the fear answer follows the turn's language", async () => {
    const r = rig();
    for (const [preferred, turn] of [
      ['en', 'es'],
      ['es', 'en'],
    ] as const) {
      const p = patientWithPlan(r, `p_fear_turn_${preferred}`, { language: preferred });
      const res = await runAction(r.deps, p.thread, 'record_treatment_reason', { reason: 'fear' }, { ...assistant, lang: turn });
      expect(res, `${preferred} on a ${turn} turn`).toMatchObject({ ok: true, say: FEAR_TEXT[turn] });
    }
  });

  it('fear says the fixed text in the patient\'s language and it passes detectOutbound', async () => {
    const r = rig();
    const humanName = humanFirstName(getAssistantSettings(r.db));
    for (const language of ['en', 'es'] as const) {
      const p = patientWithPlan(r, `p_fear_${language}`, { language });
      const res = await call(r, p.thread, { reason: 'fear' });
      expect(res, language).toMatchObject({ ok: true, say: FEAR_TEXT[language], value: { reason: 'fear', next: 'clinical_task' } });
      // The run goes on, and a Clinical task is open.
      expect(getRun(r.db, p.run as number)?.state).toBe('active');
      // The fixed texts themselves pass the outbound checks, whole.
      expect(detectOutbound(FEAR_TEXT[language], { humanName }), language).toEqual([]);
    }
    expect(FEAR_TEXT.es).not.toBe(FEAR_TEXT.en);
    expect(FEAR_TEXT.en).toBe("Many people feel nervous about dental work, and that's okay. We'll go at your pace, and you can ask the doctor anything before you decide.");
    const teams = r.db.prepare("SELECT t.key FROM conversations c JOIN teams t ON t.id = c.team_id WHERE c.ops_type = 'treatment_reason' ORDER BY c.id").pluck().all();
    expect(teams).toEqual(['clinical', 'clinical']);
    // No other reason carries a fixed sentence, and the action itself sends nothing.
    const cost = patientWithPlan(r, 'p_nosay');
    expect(await call(r, cost.thread, { reason: 'cost' })).not.toHaveProperty('say');
    expect(r.db.prepare("SELECT COUNT(*) FROM conversation_messages WHERE direction = 'out'").pluck().get()).toBe(0);
  });

  it('the timeline reads the reason and the records request as words', () => {
    const r = rig();
    const names = nameLookup(r.db);
    const event = (type: string, detail: Record<string, unknown>): EventRow => ({ id: 1, conversation_id: 1, at: NOW_ISO, actor_kind: 'assistant', actor_id: null, type, detail }) as EventRow;
    expect(eventText(event('treatment_reason', { reason: 'cost' }), names)).toBe('Treatment reason: Cost');
    expect(eventText(event('treatment_reason', { reason: 'spouse' }), names)).toBe('Treatment reason: Needs to talk to family');
    expect(eventText(event('treatment_reason', { reason: 'second_opinion' }), names)).toBe('Treatment reason: Second opinion');
    // A code this build does not know reads without it.
    expect(eventText(event('treatment_reason', { reason: 'x' }), names)).toBe('Treatment reason');
    expect(eventText(event('records_request', { request_id: 'rr_1', what: 'xrays', to: 'patient' }), names)).toBe('Records request created in Dentrix');
  });

  it('the upgraded scenario names real actions, and the catalog would save it', () => {
    const r = rig();
    upgradeTreatmentScenario(r.db);
    const scenario = getScenario(r.db, 'treatment_followup')!;
    expect(scenario.steps).not.toBe(ATLANTIC_SCENARIOS.find((s) => s.key === 'treatment_followup')?.steps);
    for (const name of actionsIn(scenario.steps)) expect(actionNamed(name), name).toBeDefined();
    expect(actionsIn(scenario.steps)).toContain('record_treatment_reason');
    // The same text goes through the scenario editor's own check.
    expect(() => upsertScenario(r.db, scenario)).not.toThrow();
  });
});
