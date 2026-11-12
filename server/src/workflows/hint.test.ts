import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, testAudience, testCadence, tmpDb, type TmpDb } from '../../test/helpers.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { PRACTICE_TIME_ZONE, type CadenceStep, type ConversationRow } from '../contracts.js';
import { openPatientConversation } from '../conversations/core.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { createWorkflowHint } from './hint.js';
import { insertWorkflow, saveSettings } from './store.js';

const phx = (date: string, time: string): Date => zonedInstant(date, time, PRACTICE_TIME_ZONE);
const NOW = phx('2026-11-10', '10:00');
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
  setClockForTests(null);
});

const TEXT = 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.';

function scenario(db: TmpDb['db'], key: string): void {
  upsertScenario(db, ScenarioInput.parse({ key, title: `Scenario ${key}`, when_applies: 'A reply to a recall.', steps: '1. Answer.', policy: 'auto', team_key: null }));
}

/** A run of the workflow for the patient, and a step row on the conversation, as the engine writes them. */
function stepRow(db: TmpDb['db'], o: { wf: number; run?: number; conversation: number; step: string; version: number; outcome: string; at: string; attempt?: number }): number {
  const run =
    o.run ??
    Number(
      db
        .prepare(
          `INSERT INTO workflow_runs (workflow_id, subject_kind, subject_id, patient_id, audience_ref, anchor, state, created_at, updated_at)
           VALUES (?, 'patient', 'p_hint', 'p_hint', ?, '2026-11-01', 'active', ?, ?)`,
        )
        .run(o.wf, `due:${o.at}`, o.at, o.at).lastInsertRowid,
    );
  db.prepare(
    `INSERT INTO workflow_run_steps (run_id, step_id, version, attempt, kind, channel, client_ref, outcome, conversation_id, at)
     VALUES (?, ?, ?, ?, 'message', 'sms', ?, ?, ?, ?)`,
  ).run(run, o.step, o.version, o.attempt ?? 1, `wf:${run}:${o.step}:${o.attempt ?? 1}`, o.outcome, o.conversation, o.at);
  return run;
}

describe('the workflow turn hint', () => {
  it('a workflow message in the last 14 days hints its scenario and wf:<key>; older or none → null', () => {
    setClockForTests(() => NOW.getTime());
    tmp = tmpDb();
    const db = tmp.db;
    scenario(db, 'recall_reply');
    scenario(db, 'recall_questions');
    const audience = testAudience({ reply_scenario: 'recall_reply' });
    const hint = createWorkflowHint([audience]);
    addCrmPatient(db, { id: 'p_hint', phone: '+16025550171', recall_due: '2026-11-01' });
    const c = openPatientConversation(db, { channel: 'sms', address: '+16025550171', patient_id: 'p_hint' }, { kind: 'system' }).conversation;
    const other = openPatientConversation(db, { channel: 'sms', address: '+16025550172' }, { kind: 'system' }).conversation;
    const ask: CadenceStep = { id: 's1', timing: { day: 0 }, kind: 'assistant', channel: 'sms', scenario_key: 'recall_questions', template: TEXT };
    const plain: CadenceStep = { id: 's2', timing: { day: 7 }, kind: 'message', channel: 'sms', template: TEXT };
    const wf = insertWorkflow(
      db,
      { key: 'wf_hint', name: 'Hint', description: '', pattern: 'cadence', kind: 'recall', status: 'on', seeded: false, banner: null },
      testCadence({ steps: [ask, plain] }),
      { kind: 'system' },
    ).id;
    const at = (row: ConversationRow) => hint.hint(db, row, NOW);

    // None yet, and a step that was not sent (deferred) is no message.
    expect(at(c)).toBeNull();
    const run = stepRow(db, { wf, conversation: c.id, step: 's1', version: 1, outcome: 'deferred', at: daysAgo(2) });
    expect(at(c)).toBeNull();

    // An assistant step names its own scenario.
    stepRow(db, { wf, run, conversation: c.id, step: 's1', version: 1, outcome: 'sent', at: daysAgo(13), attempt: 2 });
    expect(at(c)).toEqual({ scenario_key: 'recall_questions', via: 'wf:wf_hint' });
    // Another conversation is not hinted.
    expect(at(other)).toBeNull();

    // The latest sent step wins; a message step names the audience's reply scenario.
    stepRow(db, { wf, run, conversation: c.id, step: 's2', version: 1, outcome: 'sent', at: daysAgo(1) });
    expect(at(c)).toEqual({ scenario_key: 'recall_reply', via: 'wf:wf_hint' });

    // The step is read as it was sent: a later edit that makes s2 ask another scenario changes nothing.
    saveSettings(db, 'wf_hint', testCadence({ steps: [{ ...ask, id: 's2', timing: { day: 7 } }] }), { kind: 'system' }, { audiences: [audience] });
    expect(at(c)).toEqual({ scenario_key: 'recall_reply', via: 'wf:wf_hint' });

    // A scenario that no longer exists names nothing (FD-37 deletes unused scenarios).
    db.prepare("DELETE FROM scenarios WHERE key = 'recall_reply'").run();
    expect(at(c)).toBeNull();

    // Older than 14 days: nothing.
    scenario(db, 'recall_reply');
    db.prepare('UPDATE workflow_run_steps SET at = ? WHERE conversation_id = ?').run(daysAgo(15), c.id);
    expect(at(c)).toBeNull();
  });
});
