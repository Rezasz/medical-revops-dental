// The workflows API (spec §6.5, §11 "Admin-only", §11.1 "Creating workflows"). Any signed-in user may read and may
// pause or stop a run, since that only lowers outreach; everything else is an admin's. Switching a cadence on, and
// editing one while it is on, need a fresh preview token for exactly those settings. Every write is audited with keys
// and ids only; logs carry keys, ids and counts, never a name, an address, a template or a token.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import {
  RUN_EXIT_REASONS,
  RUN_STATES,
  TEMPLATE_FIELDS,
  type AudienceInfo,
  type CadenceKind,
  type CadenceSettings,
  type ConversationActor,
  type PatternSettings,
  type SessionUser,
  type WorkflowDetail,
  type WorkflowSummary,
} from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { outreachPaused } from '../gate/gate.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { now as clockNow } from '../lib/clock.js';
import { enrolment } from '../workflows/cadence.js';
import { PATTERN_ENGINES } from '../workflows/engines.js';
import { cadenceLive, goalsSince, resultsSince, runRow, workflowCounts } from '../workflows/live.js';
import { checkPreviewToken, previewCadence, unavailableFields } from '../workflows/preview.js';
import { getRun, pauseRun, resumeRun, stopRun, type RunRaw } from '../workflows/runs.js';
import { archiveWorkflow, checkName, checkSettings, getWorkflow, insertWorkflow, keyFor, listWorkflows, saveSettings, setStatus } from '../workflows/store.js';
import { checkCadenceSettings, SettingsError } from '../workflows/templates.js';
import { audienceInfo, cadenceSettingsSchema, WorkflowError, type AudienceDef, type WorkflowRecord } from '../workflows/types.js';

/** Why a switch or a save is refused: the 409's code, and for a field the practice cannot fill, the field names. */
type Refusal = { refused: string; fields?: string[] };

const RUNS_PAGE = 50;
const DAY_MS = 86_400_000;
const BLANK_TEMPLATE = 'Hi {first_name}, this is {practice_name}. Reply to this message, or STOP to opt out.';

const name = z.string().trim().min(1).max(80);
const token = z.string().min(1).max(200);
const createBody = z.strictObject({ name, from: z.string().min(1).max(48).nullable(), audience_key: z.string().min(1).max(48).optional() });
const putBody = z.strictObject({ name: name.optional(), description: z.string().trim().max(300).optional(), settings: z.unknown(), preview_token: token.optional() });
const previewBody = z.strictObject({ settings: z.unknown().optional() });
const statusBody = z.strictObject({ status: z.enum(['on', 'off']), preview_token: token.optional() });
const runsQuery = z.strictObject({
  step: z.string().regex(/^s[0-9]{1,3}$/).optional(),
  state: z.enum(RUN_STATES).optional(),
  exit: z.enum(RUN_EXIT_REASONS).optional(),
  before: z.string().regex(/^\d{1,15}$/).optional(),
});

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** A refusal of the settings: every issue with its path and code, never a value. */
const invalidSettings = (reply: FastifyReply, err: SettingsError): FastifyReply => reply.code(400).send({ error: 'invalid_settings', issues: err.issues });

/** The store's refusals: 404 not_found, 409 for the others. Anything else is the caller's to throw. */
function refused(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof SettingsError) return invalidSettings(reply, err);
  if (err instanceof WorkflowError) return sendError(reply, err.code === 'not_found' ? 404 : 409, err.code);
  throw err;
}

/** The conversation actor for a signed-in user: the owner is break-glass, staff carry their id. */
function actorOf(user: SessionUser | null): ConversationActor {
  return user?.kind === 'staff' ? { kind: 'staff', id: user.staff_id } : { kind: 'break_glass' };
}

function write<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}

export async function workflowRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const reader = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };
  const settingsKey = parseSettingsKey(deps.env.SETTINGS_KEY);
  // Read at call time: deps.scheduler is set after the routes are registered.
  const audiences = (): readonly AudienceDef[] => deps.scheduler.audiences;
  const audienceOf = (settings: CadenceSettings): AudienceDef | undefined => audiences().find((a) => a.key === settings.audience.key);
  const engineOf = (pattern: WorkflowRecord['pattern']) => PATTERN_ENGINES.find((e) => e.pattern === pattern);
  const live = (key: string): WorkflowRecord | null => {
    const wf = getWorkflow(db, key);
    return wf && wf.status !== 'archived' ? wf : null;
  };
  /** A cadence's stored settings, parsed into the schema's order (the token hashes them). */
  const cadenceOf = (wf: WorkflowRecord): CadenceSettings => cadenceSettingsSchema.parse(wf.settings);

  /**
   * Why switching on (or editing while on) is refused, or null: a token for exactly these settings in the last 15 real
   * minutes, and no field a template uses that the practice cannot fill.
   */
  function onRefusal(wf: WorkflowRecord, settings: CadenceSettings, audience: AudienceDef | undefined, given: string | undefined): Refusal | null {
    if (given === undefined) return { refused: 'preview_required' };
    if (checkPreviewToken(settingsKey, wf.key, settings, given) !== 'ok') return { refused: 'preview_stale' };
    const fields = audience ? unavailableFields(deps, settings, audience) : [];
    // Names only: the same list the preview shows, never a template or a token.
    if (fields.length > 0) return { refused: 'field_unavailable', fields };
    return null;
  }
  const refusal = (reply: FastifyReply, why: Refusal): FastifyReply => reply.code(409).send(why.fields ? { error: why.refused, fields: why.fields } : { error: why.refused });

  function updatedBy(wf: WorkflowRecord): string | null {
    const v = db.prepare('SELECT created_by_kind, created_by_id FROM workflow_versions WHERE workflow_id = ? AND version = ?').get(wf.id, wf.version) as
      | { created_by_kind: string; created_by_id: number | null }
      | undefined;
    if (v?.created_by_kind === 'break_glass') return 'Owner';
    if (v?.created_by_kind !== 'staff' || v.created_by_id === null) return null;
    const a = db.prepare('SELECT first_name, last_name FROM agents WHERE id = ?').get(v.created_by_id) as { first_name: string; last_name: string } | undefined;
    return a ? `${a.first_name} ${a.last_name}`.trim() : null;
  }

  function summaryOf(wf: WorkflowRecord, at: Date): WorkflowSummary {
    const row = db.prepare('SELECT description, banner, seeded, updated_at FROM workflows WHERE id = ?').get(wf.id) as {
      description: string;
      banner: string | null;
      seeded: number;
      updated_at: string;
    };
    const cadence = wf.pattern === 'cadence' ? (wf.settings as CadenceSettings) : null;
    const since = new Date(at.getTime() - 7 * DAY_MS);
    const { sent, replied, booked } = resultsSince(db, wf.id, since);
    const engine = engineOf(wf.pattern);
    return {
      key: wf.key,
      name: wf.name,
      description: row.description,
      pattern: wf.pattern,
      kind: wf.kind,
      status: wf.status === 'on' ? 'on' : 'off',
      seeded: row.seeded === 1,
      banner: row.banner,
      version: wf.version,
      audience_label: cadence ? (audienceOf(cadence)?.label ?? null) : null,
      steps: cadence?.steps.length ?? 0,
      results_7d: { sent, replied, booked, goals: goalsSince(db, wf.id, since) },
      goal: cadence ? (audienceOf(cadence)?.goal ?? null) : null,
      cadence,
      ...workflowCounts(db, wf),
      updated_at: row.updated_at,
      updated_by: updatedBy(wf),
      figures: wf.pattern === 'cadence' ? [] : (engine?.figures?.(db, wf, at) ?? []),
    };
  }

  function detailOf(wf: WorkflowRecord): WorkflowDetail {
    const at = clockNow();
    const teams = listTeams(db).map((t) => ({ key: t.key, name: t.name }));
    if (wf.pattern === 'cadence') {
      const settings = wf.settings as CadenceSettings;
      const found = audienceOf(settings);
      // An audience no longer in the code still shows its key, so the workflow can be read and switched off.
      const audience: AudienceInfo = found
        ? audienceInfo(found)
        : { key: settings.audience.key, kind: wf.kind ?? 'recall', label: settings.audience.key, description: '', subject: 'patient', anchor: 'date', goal: null, reply_scenario: null, params: [], fields: [] };
      return { ...summaryOf(wf, at), teams, fields: [...TEMPLATE_FIELDS, ...audience.fields], pattern: 'cadence', settings, audience };
    }
    const engine = engineOf(wf.pattern);
    return { ...summaryOf(wf, at), teams, fields: [], pattern: wf.pattern, settings: wf.settings as PatternSettings, params: [...(engine?.params?.(db, wf) ?? [])] };
  }

  const audit = (user: SessionUser | null, action: Parameters<typeof recordAudit>[1]['action'], target: { kind: string; id: string | number }, detail: Record<string, string | number | null>): void =>
    recordAudit(db, { actor: auditActorOf(user), action, target, detail });

  // ───────────── reads ─────────────

  app.get('/api/workflows', reader, async () => {
    const at = clockNow();
    return { workflows: listWorkflows(db).map((wf) => summaryOf(wf, at)), outreach_paused: outreachPaused(db) };
  });

  app.get('/api/workflows/audiences', reader, async () => ({ audiences: audiences().map(audienceInfo) }));

  app.get<{ Params: { key: string } }>('/api/workflows/:key', reader, async (req, reply) => {
    const wf = live(req.params.key);
    return wf ? { workflow: detailOf(wf) } : sendError(reply, 404, 'not_found');
  });

  app.get<{ Params: { key: string } }>('/api/workflows/:key/live', reader, async (req, reply) => {
    const wf = live(req.params.key);
    if (!wf) return sendError(reply, 404, 'not_found');
    const at = clockNow();
    if (wf.pattern === 'cadence') return { live: { pattern: 'cadence', cadence: cadenceLive(db, { ...wf, settings: cadenceOf(wf) }, at, audiences()) } };
    const engine = engineOf(wf.pattern);
    return engine ? { live: engine.live(db, wf, at) } : sendError(reply, 404, 'not_found');
  });

  app.get<{ Params: { key: string } }>('/api/workflows/:key/runs', reader, async (req, reply) => {
    const wf = live(req.params.key);
    if (!wf) return sendError(reply, 404, 'not_found');
    const q = runsQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    const where = ['r.workflow_id = @wf'];
    if (q.data.step !== undefined) {
      where.push("(CASE WHEN r.state IN ('active', 'paused') THEN coalesce(r.next_step_id, r.last_step_id) ELSE r.last_step_id END) = @step");
    }
    if (q.data.state !== undefined) where.push('r.state = @state');
    if (q.data.exit !== undefined) where.push('r.exit_reason = @exit');
    if (q.data.before !== undefined) where.push('r.id < @before');
    const rows = db
      .prepare(`SELECT r.*, w.key AS workflow_key FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE ${where.join(' AND ')} ORDER BY r.id DESC LIMIT @limit`)
      .all({ wf: wf.id, step: q.data.step ?? null, state: q.data.state ?? null, exit: q.data.exit ?? null, before: q.data.before !== undefined ? Number(q.data.before) : null, limit: RUNS_PAGE + 1 }) as RunRaw[];
    const settings = wf.pattern === 'cadence' ? (wf.settings as CadenceSettings) : null;
    const page = rows.slice(0, RUNS_PAGE);
    return { runs: page.map((r) => runRow(db, r, settings)), next: rows.length > RUNS_PAGE ? String(page[page.length - 1]?.id) : null };
  });

  // ───────────── admin writes ─────────────

  app.post('/api/workflows', admin, async (req, reply) => {
    const body = createBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const { from } = body.data;
    // `from` is audited as the source's stored key, never as the request's string.
    let shape: { pattern: 'cadence'; kind: CadenceKind; description: string; settings: unknown; from: string };
    if (from !== null) {
      const source = live(from);
      if (!source) return sendError(reply, 404, 'not_found');
      // Only a cadence is copied: an exception or report workflow is one code-defined check keyed by its own key, so a
      // copy would run nothing, and it has no kind for the new key (PM consult 28).
      if (source.pattern !== 'cadence' || source.kind === null) return sendError(reply, 400, 'invalid_request', 'invalid: from');
      const description = (db.prepare('SELECT description FROM workflows WHERE id = ?').pluck().get(source.id) as string) ?? '';
      shape = { pattern: source.pattern, kind: source.kind, description, settings: source.settings, from: source.key };
    } else {
      const audience = audiences().find((a) => a.key === body.data.audience_key);
      if (!audience) return sendError(reply, 400, 'invalid_request', 'invalid: audience_key');
      const settings: CadenceSettings = {
        audience: { key: audience.key, params: Object.fromEntries(audience.params.map((p) => [p.name, p.default])) },
        steps: [{ id: 's1', timing: audience.anchor === 'instant' ? { hours: 0 } : { day: 0 }, kind: 'message', channel: 'sms', template: BLANK_TEMPLATE }],
        exit_on: audience.goal ? [audience.goal] : [],
        on_exhausted: null,
        daily_cap: 50,
      };
      shape = { pattern: 'cadence', kind: audience.kind, description: '', settings, from: 'blank' };
    }
    try {
      const wf = write(db, () => {
        // A copy is checked as a blank is: what is saved is always valid settings.
        const settings = checkSettings(db, shape.pattern, shape.settings, { audiences: audiences() });
        checkName(body.data.name);
        // The key is the kind's next number, never the name: the name is a display field only.
        const created = insertWorkflow(
          db,
          { key: keyFor(db, shape.kind), name: body.data.name, description: shape.description, pattern: shape.pattern, kind: shape.kind, status: 'off', seeded: false, banner: null },
          settings,
          actorOf(req.user),
          deps.log,
        );
        audit(req.user, 'workflow.create', { kind: 'workflow', id: created.key }, { key: created.key, from: shape.from });
        return created;
      });
      req.log.info({ workflow: wf.key, action: 'create' }, 'workflow');
      return { workflow: detailOf(wf) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.put<{ Params: { key: string } }>('/api/workflows/:key', admin, async (req, reply) => {
    const body = putBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const { settings: raw, preview_token, name: newName, description } = body.data;
    try {
      const result = write(db, (): WorkflowRecord | Refusal => {
        const wf = live(req.params.key);
        if (!wf) throw new WorkflowError('not_found');
        // A rename takes create's rule, or create-then-rename would get round it.
        if (newName !== undefined) checkName(newName);
        if (wf.pattern === 'cadence') {
          const { settings, audience } = checkCadenceSettings(db, raw, audiences());
          if (wf.status === 'on') {
            const why = onRefusal(wf, settings, audience, preview_token);
            if (why) return why;
          }
        }
        const saved = saveSettings(db, wf.key, raw, actorOf(req.user), {
          audiences: audiences(),
          log: deps.log,
          ...(newName !== undefined ? { name: newName } : {}),
          ...(description !== undefined ? { description } : {}),
        });
        audit(req.user, 'workflow.update', { kind: 'workflow', id: saved.key }, { key: saved.key, version: saved.version });
        return saved;
      });
      if ('refused' in result) return refusal(reply, result);
      req.log.info({ workflow: result.key, action: 'update', version: result.version }, 'workflow');
      return { workflow: detailOf(result) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { key: string } }>('/api/workflows/:key/preview', admin, async (req, reply) => {
    const body = previewBody.safeParse(req.body ?? {});
    if (!body.success) return invalid(reply, body.error);
    const wf = live(req.params.key);
    if (!wf) return sendError(reply, 404, 'not_found');
    if (wf.pattern !== 'cadence') return sendError(reply, 409, 'no_preview');
    try {
      const { settings, audience } = checkCadenceSettings(db, body.data.settings ?? wf.settings, audiences());
      const preview = previewCadence(deps, wf, settings, audience, clockNow());
      req.log.info({ workflow: wf.key, action: 'preview', count: preview.count, batch: preview.batch, excluded: preview.excluded }, 'workflow');
      return { preview };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { key: string } }>('/api/workflows/:key/status', admin, async (req, reply) => {
    const body = statusBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const to = body.data.status;
    try {
      const result = write(db, (): WorkflowRecord | Refusal => {
        const wf = live(req.params.key);
        if (!wf) throw new WorkflowError('not_found');
        let count: number | null = null;
        if (to === 'on' && wf.pattern === 'cadence') {
          const settings = cadenceOf(wf);
          const audience = audienceOf(settings);
          const why = onRefusal(wf, settings, audience, body.data.preview_token);
          if (why) return why;
          // The preview's count, as of now: who would enter at the first tick.
          count = audience ? enrolment(db, { ...wf, settings }, audience, clockNow()).eligible.length : 0;
        }
        if (wf.status === to) return wf;
        const changed = setStatus(db, wf.key, to);
        audit(req.user, 'workflow.status', { kind: 'workflow', id: wf.key }, { key: wf.key, to, count });
        return changed;
      });
      if ('refused' in result) return refusal(reply, result);
      req.log.info({ workflow: result.key, action: 'status', to }, 'workflow');
      return { workflow: detailOf(result) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post<{ Params: { key: string } }>('/api/workflows/:key/archive', admin, async (req, reply) => {
    try {
      write(db, () => {
        archiveWorkflow(db, req.params.key);
        audit(req.user, 'workflow.archive', { kind: 'workflow', id: req.params.key }, { key: req.params.key });
      });
      req.log.info({ workflow: req.params.key, action: 'archive' }, 'workflow');
      return { ok: true as const };
    } catch (err) {
      return refused(reply, err);
    }
  });

  // ───────────── a run: pause and stop for anyone signed in, resume for an admin ─────────────

  type RunAction = 'pause' | 'resume' | 'stop';
  const AUDIT_OF = { pause: 'workflow.run_pause', resume: 'workflow.run_resume', stop: 'workflow.run_stop' } as const;

  function runAction(action: RunAction) {
    return async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const id = intParam(req.params.id);
      if (id === null) return sendError(reply, 404, 'not_found');
      try {
        const run = write(db, () => {
          const found = getRun(db, id);
          if (!found) throw new WorkflowError('not_found');
          const wf = getWorkflow(db, found.workflow_key);
          let after: RunRaw;
          if (action === 'pause') after = pauseRun(db, id);
          else if (action === 'stop') after = stopRun(db, id, actorOf(req.user));
          else {
            if (!wf || wf.pattern !== 'cadence') throw new WorkflowError('run_state');
            after = resumeRun(db, id, cadenceOf(wf));
          }
          audit(req.user, AUDIT_OF[action], { kind: 'run', id }, { key: found.workflow_key, run: id });
          return { after, settings: wf?.pattern === 'cadence' ? (wf.settings as CadenceSettings) : null };
        });
        req.log.info({ run_id: id, action: `run_${action}` }, 'workflow');
        return { run: runRow(db, run.after, run.settings) };
      } catch (err) {
        return refused(reply, err);
      }
    };
  }

  app.post<{ Params: { id: string } }>('/api/workflows/runs/:id/pause', reader, runAction('pause'));
  app.post<{ Params: { id: string } }>('/api/workflows/runs/:id/resume', admin, runAction('resume'));
  app.post<{ Params: { id: string } }>('/api/workflows/runs/:id/stop', reader, runAction('stop'));
}
