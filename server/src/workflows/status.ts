// Switching a workflow on or off (spec §6.5 "Turning on outreach"), moved out of `POST /api/workflows/:key/status`
// unchanged (PM consult 36) so that a person's OK on an assistant proposal (FD-60) runs this same code and never a copy.
// Switching a cadence on needs FD-44's preview token for exactly its stored settings, and no field a template uses that
// the practice cannot fill. The change and its `workflow.status` audit are one write. The routes keep their HTTP answers.

import { auditActorOf, recordAudit } from '../audit/index.js';
import type { CadenceSettings, SessionUser } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { now as clockNow } from '../lib/clock.js';
import { enrolment } from './cadence.js';
import { checkPreviewToken, unavailableFields } from './preview.js';
import { getWorkflow, setStatus } from './store.js';
import { cadenceSettingsSchema, WorkflowError, type AudienceDef, type WorkflowRecord } from './types.js';

/** Why a switch or a save is refused: the 409's code, and for a field the practice cannot fill, the field names. */
export type Refusal = { refused: string; fields?: string[] };

function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

/**
 * Why switching on (or editing while on) is refused, or null: a token for exactly these settings in the last 15 real
 * minutes, and no field a template uses that the practice cannot fill.
 */
export function switchRefusal(deps: AppDeps, wf: WorkflowRecord, settings: CadenceSettings, audience: AudienceDef | undefined, given: string | undefined): Refusal | null {
  if (given === undefined) return { refused: 'preview_required' };
  if (checkPreviewToken(parseSettingsKey(deps.env.SETTINGS_KEY), wf.key, settings, given) !== 'ok') return { refused: 'preview_stale' };
  const fields = audience ? unavailableFields(deps, settings, audience) : [];
  // Names only: the same list the preview shows, never a template or a token.
  if (fields.length > 0) return { refused: 'field_unavailable', fields };
  return null;
}

/**
 * Switches the workflow `to` on or off in one write, with its `workflow.status` audit (the preview's count when a cadence
 * goes on). Throws WorkflowError('not_found') for a missing or archived key; answers a Refusal when switching on is refused.
 */
export function setWorkflowStatus(deps: AppDeps, key: string, to: 'on' | 'off', previewToken: string | undefined, user: SessionUser | null): WorkflowRecord | Refusal {
  const { db } = deps;
  // Read at call time: deps.scheduler is set after the routes are registered.
  const audienceOf = (settings: CadenceSettings): AudienceDef | undefined => deps.scheduler.audiences.find((a) => a.key === settings.audience.key);
  const live = (k: string): WorkflowRecord | null => {
    const wf = getWorkflow(db, k);
    return wf && wf.status !== 'archived' ? wf : null;
  };
  /** A cadence's stored settings, parsed into the schema's order (the token hashes them). */
  const cadenceOf = (wf: WorkflowRecord): CadenceSettings => cadenceSettingsSchema.parse(wf.settings);

  return write(db, (): WorkflowRecord | Refusal => {
    const wf = live(key);
    if (!wf) throw new WorkflowError('not_found');
    let count: number | null = null;
    if (to === 'on' && wf.pattern === 'cadence') {
      const settings = cadenceOf(wf);
      const audience = audienceOf(settings);
      const why = switchRefusal(deps, wf, settings, audience, previewToken);
      if (why) return why;
      // The preview's count, as of now: who would enter at the first tick.
      count = audience ? enrolment(db, { ...wf, settings }, audience, clockNow()).eligible.length : 0;
    }
    if (wf.status === to) return wf;
    const changed = setStatus(db, wf.key, to);
    recordAudit(db, { actor: auditActorOf(user), action: 'workflow.status', target: { kind: 'workflow', id: wf.key }, detail: { key: wf.key, to, count } });
    return changed;
  });
}
