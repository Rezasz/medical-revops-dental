import { afterEach, describe, expect, it } from 'vitest';
import { makeDeps, testCadence, testEnv, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { PRACTICE_TIME_ZONE, type CadenceKind, type EngineLine, type ModelTask, type TodayEngine } from '../contracts.js';
import { saveVoiceSettings } from '../calls/coverage.js';
import type { VoiceControl } from '../channels/types.js';
import { openPatientConversation } from '../conversations/core.js';
import { createIntegration, setEnabled } from '../integrations/store.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { insertWorkflow } from '../workflows/store.js';
import { enginesFor } from './engines.js';

const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
// Wednesday 2026-11-11, 07:05 practice time.
const NOW = phx('2026-11-11', '07:05');
const TEXT = 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.';

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
afterEach(async () => {
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = undefined;
  setClockForTests(null);
});

/** Closes the current database, so a test can build a second install. */
function release(): void {
  made?.tmp.cleanup();
  made = undefined;
}

function fresh(env: Parameters<typeof testEnv>[0] = {}) {
  setClockForTests(() => NOW.getTime());
  made = makeDeps({ env: testEnv(env) });
  return made.deps;
}

/** fresh(), with no model key for `task`'s provider and every other task ready; null: no key at all (FD-83). */
function keyless(task: ModelTask | null): TestDeps {
  const deps = fresh();
  deps.chatModel.keyed = task === null ? false : (t) => t !== task;
  return deps;
}

const cadence = (db: TestDeps['db'], key: string, kind: CadenceKind, status: 'on' | 'off', over: { seeded?: boolean; banner?: string | null } = {}) =>
  insertWorkflow(db, { key, name: key, description: '', pattern: 'cadence', kind, status, seeded: over.seeded ?? false, banner: over.banner ?? null }, testCadence(), { kind: 'system' });

function step(db: TestDeps['db'], runId: number, stepId: string, at: string): void {
  db.prepare("INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, at) VALUES (?, ?, 1, 1, 'message', 'sms', ?, 'sent', ?)").run(runId, stepId, `wf:${runId}:${stepId}:1`, at);
}
function run(db: TestDeps['db'], wf: number, patient: string, f: { replied_at?: string; goal_at?: string }): number {
  return Number(
    db
      .prepare(
        `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, state, created_at, updated_at, replied_at, goal, goal_at)
         VALUES (?, 'patient', ?, ?, 'due:2026-11-11', '2026-11-11', 'active', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', ?, ?, ?)`,
      )
      .run(wf, patient, patient, f.replied_at ?? null, f.goal_at ? 'booked' : null, f.goal_at ?? null).lastInsertRowid,
  );
}

const lineOf = (cards: TodayEngine[], key: string): EngineLine => {
  const line = cards.flatMap((c) => c.lines).find((l) => l.key === key);
  expect(line, `engine line ${key}`).toBeDefined();
  return line as EngineLine;
};

describe('your engines', () => {
  it('on is Live with today\'s numbers, off is Setting up with its banner, none is Available', () => {
    const deps = fresh();
    const db = deps.db;
    const recall = cadence(db, 'recall', 'recall', 'on');
    const r1 = run(db, recall.id, 'p_e1', { replied_at: phx('2026-11-11', '06:30').toISOString(), goal_at: phx('2026-11-11', '06:50').toISOString() });
    const r2 = run(db, recall.id, 'p_e2', {});
    step(db, r1, 's1', phx('2026-11-11', '06:00').toISOString());
    step(db, r2, 's1', phx('2026-11-11', '06:10').toISOString());
    // Yesterday's send is not today's number.
    step(db, r2, 's2', phx('2026-11-10', '17:00').toISOString());
    cadence(db, 'balance_reminders', 'balance', 'off', { seeded: true, banner: 'Starts once the practice approves its balance text' });
    cadence(db, 'no_show_followup', 'no_show', 'off');

    const { cards } = enginesFor(deps, NOW);
    expect(cards.map((c) => [c.key, c.number, c.name])).toEqual([
      ['gtm', '01', 'GTM Foundation'],
      ['growth', '02', 'Growth & Scale'],
      ['automation', '03', 'AI Automation'],
    ]);
    expect(lineOf(cards, 'recall')).toMatchObject({ label: 'Recall', state: 'live', detail: '2 sent · 1 replied · 1 booked today', href: '/workflows/recall' });
    // Off and seeded: its banner. Off and made by an admin: Setting up with no detail.
    expect(lineOf(cards, 'balance')).toMatchObject({ label: 'Balance reminders', state: 'setting_up', detail: 'Starts once the practice approves its balance text' });
    expect(lineOf(cards, 'no_show')).toMatchObject({ label: 'No-show follow-up', state: 'setting_up', detail: null });
    // No workflow of the kind at all.
    expect(lineOf(cards, 'reactivation')).toMatchObject({ label: 'Reactivation', state: 'available', detail: null });
    expect(lineOf(cards, 'speed_to_lead')).toMatchObject({ label: 'Speed-to-lead follow-up', state: 'available' });
    // The three growth cards' kinds, one line each.
    expect(cards.find((c) => c.key === 'growth')?.lines.map((l) => l.label)).toEqual([
      'Recall',
      'Treatment follow-up',
      'Balance reminders',
      'Reactivation',
      'No-show follow-up',
      'Review requests',
    ]);
    // Website and Reviews wait for Milestone 5.
    expect(lineOf(cards, 'website')).toMatchObject({ state: 'available', href: null });
    expect(lineOf(cards, 'reputation')).toMatchObject({ state: 'available', href: null });
  });

  it('the front desk is Setting up without an LLM key', () => {
    const auto = ScenarioInput.parse({ key: 'hours', title: 'Hours', when_applies: 'The patient asks when the practice is open.', steps: '1. Answer from the practice facts.', policy: 'auto', team_key: null });
    const draft = { ...auto, key: 'drafty', title: 'Drafty', policy: 'draft' as const };
    const sms = (deps: TestDeps): void => {
      const view = createIntegration(deps.db, { kind: 'channel', provider: 'mock_sms', role: 'sms', name: 'Mock SMS', config: { base_url: 'http://127.0.0.1:9', from_number: '+16025550150' } });
      setEnabled(deps.db, view.id, true);
    };

    // A key and an auto scenario: Live, and so are the texts with an enabled SMS channel.
    const live = fresh();
    upsertScenario(live.db, auto);
    sms(live);
    let cards = enginesFor(live, NOW).cards;
    expect(lineOf(cards, 'front_desk')).toMatchObject({ state: 'live', label: 'AI front desk' });
    expect(lineOf(cards, 'texts_chat')).toMatchObject({ state: 'live' });
    release();

    // An auto scenario and an SMS channel but no key for the patient chat's provider: Setting up, never Live.
    const noKey = keyless('patient_chat');
    upsertScenario(noKey.db, auto);
    sms(noKey);
    cards = enginesFor(noKey, NOW).cards;
    expect(lineOf(cards, 'front_desk').state).toBe('setting_up');
    expect(lineOf(cards, 'texts_chat').state).toBe('setting_up');
    release();

    // A key and no auto scenario (a draft scenario does not answer alone): Setting up.
    const drafts = fresh();
    upsertScenario(drafts.db, draft);
    expect(lineOf(enginesFor(drafts, NOW).cards, 'front_desk').state).toBe('setting_up');
    // The key alone, with no channel: the texts line is Setting up as well.
    expect(lineOf(enginesFor(drafts, NOW).cards, 'texts_chat').state).toBe('setting_up');
    release();

    // Neither a key nor anything else: Available.
    const bare = keyless(null);
    cards = enginesFor(bare, NOW).cards;
    expect(lineOf(cards, 'front_desk').state).toBe('available');
    expect(lineOf(cards, 'texts_chat').state).toBe('available');
  });

  it('exceptions read "{on} of {n} checks on · {open} open", and live_total counts Live lines', () => {
    const deps = fresh();
    const db = deps.db;
    upsertScenario(db, ScenarioInput.parse({ key: 'hours', title: 'Hours', when_applies: 'The patient asks when the practice is open.', steps: '1. Answer from the practice facts.', policy: 'auto', team_key: null }));
    cadence(db, 'recall', 'recall', 'on');
    cadence(db, 'treatment_followup', 'treatment', 'on');
    cadence(db, 'balance_reminders', 'balance', 'off');
    for (const [key, status] of [['eligibility', 'on'], ['records_requests', 'on'], ['unsigned_notes', 'off']] as const) {
      db.prepare("INSERT INTO workflows (key, pattern, kind, name, description, status, version, banner, seeded, created_at, updated_at) VALUES (?, 'exception', NULL, ?, '', ?, 1, NULL, 0, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')").run(key, key, status);
      db.prepare("INSERT INTO workflow_versions (workflow_id, version, settings, created_by_kind, created_at) SELECT id, 1, '{\"team_key\":\"billing\"}', 'system', '2026-11-01T00:00:00.000Z' FROM workflows WHERE key = ?").run(key);
    }
    // Two open exception items and a resolved one.
    for (const [ref, status] of [['x1', 'open'], ['x2', 'open'], ['x3', 'resolved']] as const) {
      db.prepare("INSERT INTO conversations (kind, ops_type, ops_ref, title, status, last_activity_at, created_at, updated_at) VALUES ('operations', 'exc_eligibility', ?, 'T', ?, '2026-11-11T13:00:00.000Z', '2026-11-11T13:00:00.000Z', '2026-11-11T13:00:00.000Z')").run(`exc:eligibility:${ref}`, status);
    }

    const { cards, live_total } = enginesFor(deps, NOW);
    expect(lineOf(cards, 'exceptions')).toMatchObject({ label: 'Exceptions', state: 'live', detail: '2 of 3 checks on · 2 open' });
    expect(lineOf(cards, 'front_desk').state).toBe('live');
    // Live: recall, treatment, the front desk, exceptions, Ask AI. Not live: texts (no channel), balance (off), the rest.
    const live = cards.flatMap((c) => c.lines).filter((l) => l.state === 'live');
    expect(live.map((l) => l.key).sort()).toEqual(['ask_ai', 'exceptions', 'front_desk', 'recall', 'treatment']);
    expect(live_total).toBe(5);
    // 03 AI Automation starts with these two; FD-122 and FD-59 append theirs, each pinned in its own test file.
    expect(cards.find((c) => c.key === 'automation')?.lines.map((l) => l.key).slice(0, 2)).toEqual(['front_desk', 'exceptions']);
  });
  // FD-65: "Calls answered by the voice agent" (01 GTM Foundation), from the voice channel, the coverage and the model.
  it('the calls engine line is Live, Setting up or Available from channel, coverage and LLM', () => {
    const callLine = (deps: TestDeps): EngineLine => lineOf(enginesFor(deps, NOW).cards, 'calls');
    const line = (deps: TestDeps, on: boolean): void => {
      deps.channels = { ...deps.channels, voiceControl: () => (on ? ({} as unknown as VoiceControl) : null) };
    };
    const call = (deps: TestDeps, n: number, o: { handled_by: 'agent' | 'staff'; outcome: string; day: string }): void => {
      const phone = `+160255502${String(n).padStart(2, '0')}`;
      const conv = openPatientConversation(deps.db, { channel: 'voice', address: phone }, { kind: 'system' }).conversation.id;
      const at = phx(o.day, '09:00').toISOString();
      deps.db
        .prepare(
          `INSERT INTO calls (provider_call_id, conversation_id, direction, state, answered_by, handled_by, outcome, message_floor, event_floor, turn_floor, started_at, created_at, updated_at)
           VALUES (?, ?, 'inbound', 'ended', ?, ?, ?, 0, 0, 0, ?, ?, ?)`,
        )
        .run(`call_engine_${n}`, conv, o.handled_by === 'agent' ? 'agent' : 'desk', o.handled_by, o.outcome, at, at, at);
    };

    // The line sits in 01 GTM Foundation and links to the page.
    const deps = fresh();
    const gtm = enginesFor(deps, NOW).cards.find((c) => c.key === 'gtm');
    expect(gtm?.lines.map((l) => l.key)).toContain('calls');
    // No voice channel: Available, with no numbers.
    expect(callLine(deps)).toEqual({ key: 'calls', label: 'Calls answered by the voice agent', state: 'available', detail: null, href: '/calls' });

    // A channel, a mode that answers and a key: Live, with the day's numbers (yesterday's call and the desk's are not the agent's).
    line(deps, true);
    call(deps, 1, { handled_by: 'agent', outcome: 'booked', day: '2026-11-11' });
    call(deps, 2, { handled_by: 'agent', outcome: 'answered', day: '2026-11-11' });
    call(deps, 3, { handled_by: 'staff', outcome: 'booked', day: '2026-11-11' });
    call(deps, 4, { handled_by: 'agent', outcome: 'booked', day: '2026-11-10' });
    expect(callLine(deps)).toEqual({ key: 'calls', label: 'Calls answered by the voice agent', state: 'live', detail: '2 answered · 2 booked today', href: '/calls' });
    expect(enginesFor(deps, NOW).live_total).toBeGreaterThanOrEqual(1);

    // Coverage off: Setting up.
    saveVoiceSettings(deps.db, { coverage: 'off', greeting: "Hi, you've reached the practice's virtual assistant." });
    expect(callLine(deps)).toMatchObject({ state: 'setting_up' });
    // Coverage back on, no line: Available again.
    saveVoiceSettings(deps.db, { coverage: 'always', greeting: "Hi, you've reached the practice's virtual assistant." });
    expect(callLine(deps)).toMatchObject({ state: 'live' });
    line(deps, false);
    expect(callLine(deps)).toMatchObject({ state: 'available', detail: null });
    release();

    // A channel and a mode but no key for the phone calls' model: Setting up, never Live.
    const noKey = keyless('voice_chat');
    line(noKey, true);
    expect(callLine(noKey)).toMatchObject({ state: 'setting_up', detail: '0 answered · 0 booked today' });
  });
});
