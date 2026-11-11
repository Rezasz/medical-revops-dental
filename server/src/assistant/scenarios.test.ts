import { afterEach, describe, expect, it } from 'vitest';
import { tmpDb, type TmpDb } from '../../test/helpers.js';
import { createTeam } from '../conversations/teams.js';
import { actionsIn, BUILTIN_ACTIONS, listScenarios, ScenarioInput, upsertScenario } from './scenarios.js';

let tmp: TmpDb | undefined;
afterEach(() => {
  tmp?.cleanup();
  tmp = undefined;
});

const base = {
  key: 'running_late',
  title: 'Running late',
  when_applies: 'The patient says they will be late for a visit today.',
  steps: '1. Find the visit with @get_patient_overview.\n2. Add a note with @add_note.',
  policy: 'auto' as const,
  team_key: 'front_office',
};

describe('scenarios', () => {
  it("a scenario's actions come from its @mentions and must exist", () => {
    expect(actionsIn('1. Use @find_slots, then @book_slot.\n2. If they decline, @find_slots again and @hand_off.')).toEqual(['find_slots', 'book_slot', 'hand_off']);
    // An email address mentions nothing; a mention starts a word.
    expect(actionsIn('Write to frontdesk@example.com, or call.')).toEqual([]);
    expect(actionsIn('No actions here.')).toEqual([]);
    expect(BUILTIN_ACTIONS).toEqual(['add_note', 'add_label', 'set_priority', 'hand_off', 'knowledge_lookup']);

    expect(ScenarioInput.safeParse(base).success).toBe(true);
    expect(ScenarioInput.safeParse({ ...base, steps: 'Call @launch_rockets first.' }).success).toBe(false);
    expect(ScenarioInput.safeParse({ ...base, steps: 'Check @toString.' }).success).toBe(false);
    expect(ScenarioInput.safeParse({ ...base, steps: '' }).success).toBe(false);
    expect(ScenarioInput.safeParse({ ...base, steps: 'x'.repeat(4001) }).success).toBe(false);
    expect(ScenarioInput.safeParse({ ...base, openers: ['a', 'b', 'c', 'd', 'e', 'f'] }).success).toBe(false);
    expect(ScenarioInput.safeParse({ ...base, openers: ['x'.repeat(161)] }).success).toBe(false);
  });

  it('keys, policies and teams are validated', () => {
    tmp = tmpDb();
    const { db } = tmp;
    for (const key of ['Running', 'a', '1late', 'late-for', 'x'.repeat(49), 'late for']) {
      expect(ScenarioInput.safeParse({ ...base, key }).success, key).toBe(false);
    }
    expect(ScenarioInput.safeParse({ ...base, policy: 'sometimes' }).success).toBe(false);
    expect(ScenarioInput.safeParse({ ...base, priority: 'asap' }).success).toBe(false);
    expect(ScenarioInput.safeParse({ ...base, holding: 'hello' }).success).toBe(false);
    expect(ScenarioInput.safeParse({ ...base, completes_with: 'hand_off' }).success).toBe(false);

    // A team that does not exist saves nothing.
    expect(() => upsertScenario(db, ScenarioInput.parse(base))).toThrow(expect.objectContaining({ code: 'unknown_team' }));
    expect(listScenarios(db)).toEqual([]);

    createTeam(db, { key: 'front_office', name: 'Front office' });
    const saved = upsertScenario(db, ScenarioInput.parse({ ...base, channels: ['sms', 'sms', 'whatsapp'], openers: ["I'm running late"] }));
    expect(saved).toEqual({
      ...base,
      priority: 'normal',
      holding: null,
      completes_with: null,
      channels: ['sms', 'whatsapp'],
      openers: ["I'm running late"],
      enabled: true,
    });
    // The key names one scenario: saving it again replaces it.
    upsertScenario(db, ScenarioInput.parse({ ...base, policy: 'human', enabled: false, team_key: null }));
    expect(listScenarios(db)).toHaveLength(1);
    expect(listScenarios(db)[0]).toMatchObject({ key: 'running_late', policy: 'human', enabled: false, team_key: null });
  });
});
