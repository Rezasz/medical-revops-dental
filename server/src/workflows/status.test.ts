import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, makeDeps, seedAgent, testAudience, testCadence, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { PRACTICE_TIME_ZONE, type CadenceSettings } from '../contracts.js';
import { setClockForTests } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { previewCadence } from './preview.js';
import { createScheduler } from './scheduler.js';
import { setWorkflowStatus } from './status.js';
import { getWorkflow, insertWorkflow } from './store.js';
import { checkCadenceSettings } from './templates.js';

// The switch-on moved out of the status route (PM consult 36): the same refusals and the same one write with its audit,
// now callable by an approved assistant proposal. The route's own test still drives it over HTTP.

const TODAY = '2026-11-10'; // a Tuesday
const START = zonedInstant(TODAY, '10:00', PRACTICE_TIME_ZONE).getTime();
const TEXT = 'Hi {first_name}, it is time for your cleaning at {practice_name}. Reply to book, or STOP to opt out.';

let made: { deps: TestDeps; tmp: TmpDb } | undefined;
let clockMs = START;
afterEach(async () => {
  await made?.deps.connectors.close();
  made?.tmp.cleanup();
  made = undefined;
  setClockForTests(null);
});

function rig() {
  clockMs = START;
  setClockForTests(() => clockMs);
  made = makeDeps();
  const { deps } = made;
  deps.scheduler = createScheduler(deps, {
    audiences: [testAudience(), testAudience({ key: 'test_pay', label: 'Test balance', kind: 'balance', fields: ['pay_link'], unavailableFields: () => ['pay_link'] })],
  });
  const admin = seedAgent(deps.db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  addCrmPatient(deps.db, { id: 'p_status', phone: '+16025550193', recall_due: TODAY, contact_email: false });
  const user = { kind: 'staff' as const, staff_id: admin.id, role: 'admin' as const };
  const workflow = (key: string, settings: CadenceSettings = testCadence()): void => {
    insertWorkflow(deps.db, { key, name: `Workflow ${key}`, description: '', pattern: 'cadence', kind: 'recall', status: 'off', seeded: false, banner: null }, settings, { kind: 'system' });
  };
  const preview = (key: string): string => {
    const wf = getWorkflow(deps.db, key);
    if (!wf) throw new Error('no such workflow');
    const { settings, audience } = checkCadenceSettings(deps.db, wf.settings, deps.scheduler.audiences);
    return previewCadence(deps, wf, settings, audience, new Date(clockMs)).token;
  };
  const audits = () =>
    (deps.db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'workflow.status' ORDER BY id").all() as { detail: string }[]).map((a) => ({
      ...a,
      detail: JSON.parse(a.detail) as unknown,
    }));
  const status = (key: string) => getWorkflow(deps.db, key)?.status;
  return { deps, user, workflow, preview, audits, status };
}

describe('setWorkflowStatus', () => {
  it('refuses a switch-on without a token, with a stale one, and on a field the practice cannot fill; writes nothing then', () => {
    const r = rig();
    r.workflow('wf_a');
    expect(setWorkflowStatus(r.deps, 'wf_a', 'on', undefined, r.user)).toEqual({ refused: 'preview_required' });
    expect(setWorkflowStatus(r.deps, 'wf_a', 'on', '1.abc', r.user)).toEqual({ refused: 'preview_stale' });
    // Older than 15 real minutes.
    const old = r.preview('wf_a');
    clockMs = START + 15 * 60_000 + 1_000;
    expect(setWorkflowStatus(r.deps, 'wf_a', 'on', old, r.user)).toEqual({ refused: 'preview_stale' });
    // Another workflow's token, for the same settings.
    r.workflow('wf_b');
    expect(setWorkflowStatus(r.deps, 'wf_a', 'on', r.preview('wf_b'), r.user)).toEqual({ refused: 'preview_stale' });
    // A template field the practice cannot fill keeps it off, whatever the token.
    r.workflow('wf_pay', testCadence({ audience: { key: 'test_pay', params: { days: 30 } }, steps: [{ id: 's1', timing: { day: 0 }, kind: 'message', channel: 'sms', template: `${TEXT} {pay_link}` }] }));
    expect(setWorkflowStatus(r.deps, 'wf_pay', 'on', r.preview('wf_pay'), r.user)).toEqual({ refused: 'field_unavailable', fields: ['pay_link'] });
    expect([r.status('wf_a'), r.status('wf_pay')]).toEqual(['off', 'off']);
    expect(r.audits()).toEqual([]);
    expect(() => setWorkflowStatus(r.deps, 'wf_none', 'on', undefined, r.user)).toThrow('not_found');
  });

  it("with a fresh token switches on, with one workflow.status row of { key, to, count }", () => {
    const r = rig();
    r.workflow('wf_on');
    const result = setWorkflowStatus(r.deps, 'wf_on', 'on', r.preview('wf_on'), r.user);
    expect(result).toMatchObject({ key: 'wf_on', status: 'on' });
    expect(r.status('wf_on')).toBe('on');
    expect(r.audits()).toEqual([{ actor_kind: 'staff', actor_id: r.user.staff_id, target_kind: 'workflow', target_id: 'wf_on', detail: { key: 'wf_on', to: 'on', count: 1 } }]);
    // Off needs no token, and a switch to the state it is in writes nothing more.
    setWorkflowStatus(r.deps, 'wf_on', 'off', undefined, r.user);
    setWorkflowStatus(r.deps, 'wf_on', 'off', undefined, r.user);
    expect(r.audits().map((a) => a.detail)).toEqual([
      { key: 'wf_on', to: 'on', count: 1 },
      { key: 'wf_on', to: 'off', count: null },
    ]);
  });
});
