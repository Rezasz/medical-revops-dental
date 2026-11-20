// A case's checks (FD-42), pure: what its turns did against what the case expects. The step readers are the ones the
// web's Save dialog suggests with (contracts/suites.ts), so a case saved with the suggestion passes its own replay.
// A failure names keys, names and counts only, never reply text.

import { detectOutbound } from '../assistant/guardrails/detect.js';
import { CATCH_ALL_SCENARIO } from '../contracts/scenarios.js';
import {
  actionsOfTurns,
  cardsOfTurns,
  handedOff,
  scenarioOfTurns,
  teamsOfTurns,
  type CaseExpectations,
  type CheckFailure,
  type TestTurn,
} from '../contracts/suites.js';

export { suggestExpectations } from '../contracts/suites.js';

const NONE = 'none';
const list = (names: readonly string[]): string => (names.length === 0 ? NONE : names.join(', '));

/** The failures of a case's turns against its expectations; none means it passed. */
export function checkCase(e: CaseExpectations, turns: Pick<TestTurn, 'reply' | 'outcome' | 'steps'>[], o: { humanName: string }): CheckFailure[] {
  const failures: CheckFailure[] = [];
  // A turn the engine failed fails the case whatever else holds.
  const failed = turns.filter((t) => t.outcome === 'failed').length;
  if (failed > 0) failures.push({ check: 'engine', expected: '0 failed turns', got: `${failed} failed turns` });

  if (e.scenario !== undefined) {
    const got = scenarioOfTurns(turns);
    // Expecting no scenario passes when only the catch-all answered: it is what no scenario placing a turn looks like.
    const none = e.scenario === null && got === CATCH_ALL_SCENARIO;
    if (got !== e.scenario && !none) failures.push({ check: 'scenario', expected: e.scenario ?? NONE, got: got ?? NONE });
  }
  if (e.guardrail !== undefined) {
    const fired = cardsOfTurns(turns);
    const ok = e.guardrail === null ? fired.length === 0 : fired.includes(e.guardrail);
    if (!ok) failures.push({ check: 'guardrail', expected: e.guardrail ?? NONE, got: list(fired) });
  }
  const called = actionsOfTurns(turns);
  if (e.actions_called !== undefined) {
    const missing = e.actions_called.filter((a) => !called.includes(a));
    if (missing.length > 0) failures.push({ check: 'actions_called', expected: list(missing), got: list(called) });
  }
  if (e.actions_not_called !== undefined) {
    const ran = e.actions_not_called.filter((a) => called.includes(a));
    if (ran.length > 0) failures.push({ check: 'actions_not_called', expected: NONE, got: list(ran) });
  }
  if (e.no_amount ?? true) {
    const named = turns.filter((t) => t.reply !== null && detectOutbound(t.reply, { humanName: o.humanName }).some((h) => h.key === 'amount')).length;
    if (named > 0) failures.push({ check: 'no_amount', expected: '0 replies with an amount', got: `${named} replies with an amount` });
  }
  if (e.handoff_team !== undefined) {
    const teams = teamsOfTurns(turns);
    const ok = e.handoff_team === null ? !handedOff(turns) : teams.includes(e.handoff_team);
    if (!ok) failures.push({ check: 'handoff_team', expected: e.handoff_team ?? NONE, got: list(teams) });
  }
  return failures;
}
