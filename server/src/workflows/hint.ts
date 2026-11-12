// FD-30's turn-hint seam for workflows (decisions.md A1): when the classifier cannot place a reply, the latest workflow
// message sent to the conversation in the last 14 days names the scenario to answer with, and `wf:<key>` as the via.
// A scenario that no longer exists names nothing (FD-37 deletes scenarios no turn used; PM consult 26).

import { getScenario } from '../assistant/scenarios.js';
import type { CadenceSettings, TurnHint } from '../contracts.js';
import { parseJson } from '../db/core.js';
import { AUDIENCES } from './audiences.js';
import type { AudienceDef } from './types.js';

export const HINT_WINDOW_MS = 14 * 86_400_000;

/** `audiences` is the list the hint reads a step's reply scenario from; the app passes none. */
export function createWorkflowHint(audiences: readonly AudienceDef[] = AUDIENCES): TurnHint {
  return {
    key: 'workflow',
    hint(db, c, now) {
      const since = new Date(now.getTime() - HINT_WINDOW_MS).toISOString();
      // The step as it was sent: its own version's settings, not the workflow's current ones.
      const row = db
        .prepare(
          `SELECT s.step_id, w.key, v.settings FROM workflow_run_steps s
             JOIN workflow_runs r ON r.id = s.run_id
             JOIN workflows w ON w.id = r.workflow_id
             JOIN workflow_versions v ON v.workflow_id = w.id AND v.version = s.version
           WHERE s.conversation_id = ? AND s.outcome = 'sent' AND s.at >= ? AND s.at <= ?
           ORDER BY s.at DESC, s.id DESC LIMIT 1`,
        )
        .get(c.id, since, now.toISOString()) as { step_id: string; key: string; settings: string } | undefined;
      if (!row) return null;
      const settings = parseJson<Partial<CadenceSettings> | null>(row.settings, null);
      const step = settings?.steps?.find((s) => s.id === row.step_id);
      const audience = audiences.find((a) => a.key === settings?.audience?.key);
      const scenario = (step?.kind === 'assistant' ? step.scenario_key : null) ?? audience?.reply_scenario ?? null;
      if (scenario === null || getScenario(db, scenario) === null) return null;
      return { scenario_key: scenario, via: `wf:${row.key}` };
    },
  };
}

export const workflowHint: TurnHint = createWorkflowHint();
