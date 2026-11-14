// The test cases and suites API (spec §6.6 "Test cases", FD-42). Any signed-in user reads, saves their own Playground
// session as a case, and edits or deletes their own cases; admins also manage suites, runs, filing and others' cases.
// Bodies are strict schemas: no body sets a case's patient, channel or inputs, which come from the stored session.
// Logs carry ids only; the runner logs a run's outcomes and milliseconds.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ACTIONS } from '../actions/catalog.js';
import { GUARDRAIL_CARDS } from '../assistant/guardrails/cards.js';
import { listScenarios } from '../assistant/scenarios.js';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { isAdmin, staffIdOf } from '../auth/roles.js';
import { CASE_MAX_INPUTS, SUITE_MAX_CASES, TITLE_MAX, type CaseExpectations, type LanguageCode } from '../contracts.js';
import { listTeams } from '../conversations/teams.js';
import { tx } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';
import { getSession, listSessionMessages } from '../playground/sessions.js';
import { modelChoiceSchema, modelChoices } from '../llm/models.js';
import { CompareRefused, getComparison, startComparison } from './compare.js';
import { setupFingerprint } from './fingerprint.js';
import { RunRefused } from './runner.js';
import {
  caseView,
  createCase,
  createSuite,
  deleteCase,
  deleteSuite,
  fileCase,
  getCase,
  getRun,
  getSuite,
  listCases,
  listResults,
  listRuns,
  listSuites,
  runningRun,
  updateCase,
  updateSuite,
  type StoredCase,
} from './store.js';

const key = z.string().min(1).max(64);
const title = z.string().trim().min(1).max(TITLE_MAX);
const LANGS = ['en', 'es', 'fa'] as const satisfies readonly LanguageCode[];
const expectSchema = z.strictObject({
  scenario: key.nullable().optional(),
  guardrail: key.nullable().optional(),
  actions_called: z.array(key).max(40).optional(),
  actions_not_called: z.array(key).max(40).optional(),
  no_amount: z.boolean().optional(),
  handoff_team: key.nullable().optional(),
});
const caseBody = z.strictObject({ session_id: z.number().int().positive(), title, expect: expectSchema, suite_id: z.number().int().positive().nullable().optional() });
const caseUpdate = z.strictObject({ title, expect: expectSchema });
const suiteBody = z.strictObject({ name: z.string().trim().min(1).max(80), lang: z.enum(LANGS).nullable() });
// The 50-case limit is its own error (suite_full), so the list is bounded here only against an oversized body.
// FD-105: the two models of a comparison, by name; a body with anything else is `invalid_input`.
const compareBody = z.strictObject({ a: modelChoiceSchema, b: modelChoiceSchema });
const suiteUpdate = suiteBody.extend({ case_ids: z.array(z.number().int().positive()).max(1000) });

type IdParams = { Params: { id: string } };

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** The expectations when every name in them exists; else the first field that names nothing. */
function knownExpectations(deps: AppDeps, e: z.infer<typeof expectSchema>): { expect: CaseExpectations } | { unknown: keyof CaseExpectations } {
  if (e.scenario != null && !listScenarios(deps.db).some((s) => s.key === e.scenario)) return { unknown: 'scenario' };
  const card = e.guardrail == null ? null : GUARDRAIL_CARDS.find((c) => c.id === e.guardrail);
  if (card === undefined) return { unknown: 'guardrail' };
  for (const field of ['actions_called', 'actions_not_called'] as const) {
    if ((e[field] ?? []).some((name) => !Object.hasOwn(ACTIONS, name))) return { unknown: field };
  }
  if (e.handoff_team != null && !listTeams(deps.db).some((t) => t.key === e.handoff_team)) return { unknown: 'handoff_team' };
  const { guardrail, ...rest } = e;
  return { expect: { ...rest, ...(guardrail === undefined ? {} : { guardrail: card?.id ?? null }) } };
}

/** The case for an edit: 404 when there is none (before any 403), 403 when it is another's and the caller no admin. */
function ownCase(req: FastifyRequest<IdParams>, reply: FastifyReply, deps: AppDeps): StoredCase | null {
  const id = intParam(req.params.id);
  const c = id === null ? null : getCase(deps.db, id);
  if (!c) {
    void sendError(reply, 404, 'not_found');
    return null;
  }
  if (!isAdmin(req.user) && c.created_by !== staffIdOf(req.user)) {
    void sendError(reply, 403, 'forbidden');
    return null;
  }
  return c;
}

const REFUSAL_STATUS = { not_found: 404, empty_suite: 409, run_in_progress: 409, too_many_runs: 429 } as const;

export async function suiteRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const user = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };

  // ───── reads ─────

  app.get('/api/tests/options', user, async () => ({
    scenarios: listScenarios(db).map((s) => ({ key: s.key, title: s.title })),
    cards: GUARDRAIL_CARDS.map((c) => ({ id: c.id, title: c.title })),
    actions: Object.keys(ACTIONS),
    teams: listTeams(db).map((t) => ({ key: t.key, name: t.name })),
  }));

  app.get('/api/tests/suites', user, async () => ({ suites: listSuites(db), fingerprint: setupFingerprint(db) }));

  app.get('/api/tests/cases', user, async () => ({ cases: listCases(db) }));

  app.get<IdParams>('/api/tests/suites/:id/runs', user, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || !getSuite(db, id)) return sendError(reply, 404, 'not_found');
    return { runs: listRuns(db, id) };
  });

  app.get<IdParams>('/api/tests/runs/:id', user, async (req, reply) => {
    const id = intParam(req.params.id);
    const run = id === null ? null : getRun(db, id);
    if (!run) return sendError(reply, 404, 'not_found');
    return { run, results: listResults(db, run.id) };
  });

  // ───── cases ─────

  app.post('/api/tests/cases', user, async (req, reply) => {
    const body = caseBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const suiteId = body.data.suite_id ?? null;
    if (suiteId !== null && !isAdmin(req.user)) return sendError(reply, 403, 'forbidden');
    const staffId = staffIdOf(req.user);
    const session = getSession(db, staffId, body.data.session_id);
    if (!session) return sendError(reply, 404, 'not_found');
    const inputs = listSessionMessages(db, session.id)
      .filter((m) => m.direction === 'in')
      .map((m) => m.body);
    if (inputs.length === 0) return sendError(reply, 400, 'empty_session');
    if (inputs.length > CASE_MAX_INPUTS) return sendError(reply, 400, 'too_many_messages', `at most ${CASE_MAX_INPUTS} patient messages`);
    const known = knownExpectations(deps, body.data.expect);
    if ('unknown' in known) return sendError(reply, 400, 'unknown_expectation', `unknown: ${known.unknown}`);
    if (suiteId !== null) {
      const suite = getSuite(db, suiteId);
      if (!suite) return sendError(reply, 404, 'not_found');
      if (suite.case_ids.length >= SUITE_MAX_CASES) return sendError(reply, 400, 'suite_full');
    }
    const made = tx(db, () => {
      const c = createCase(db, { title: body.data.title, channel: session.channel, patient_id: session.patient_id, inputs, expect: known.expect, created_by: staffId });
      if (suiteId !== null) fileCase(db, suiteId, c.id, SUITE_MAX_CASES);
      // The case keeps the patient, and the page shows them: saving it is a view of the record, as playing was.
      if (session.patient_id !== null) {
        recordAudit(db, { actor: auditActorOf(req.user), action: 'patient.view', target: { kind: 'patient', id: session.patient_id }, detail: { section: 'tests' } });
      }
      return c;
    });
    deps.log.info({ case_id: made.id, session_id: session.id }, 'test case saved');
    return reply.code(201).send({ case: caseView(db, made) });
  });

  app.put<IdParams>('/api/tests/cases/:id', user, async (req, reply) => {
    const c = ownCase(req, reply, deps);
    if (!c) return reply;
    const body = caseUpdate.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const known = knownExpectations(deps, body.data.expect);
    if ('unknown' in known) return sendError(reply, 400, 'unknown_expectation', `unknown: ${known.unknown}`);
    const updated = updateCase(db, c.id, { title: body.data.title, expect: known.expect });
    if (!updated) return sendError(reply, 404, 'not_found');
    return { case: caseView(db, updated) };
  });

  app.delete<IdParams>('/api/tests/cases/:id', user, async (req, reply) => {
    const c = ownCase(req, reply, deps);
    if (!c) return reply;
    deleteCase(db, c.id);
    return { ok: true as const };
  });

  // ───── suites (admins) ─────

  app.post('/api/tests/suites', admin, async (req, reply) => {
    const body = suiteBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const suite = tx(db, () => {
      const s = createSuite(db, body.data);
      if (s) recordAudit(db, { actor: auditActorOf(req.user), action: 'test_suite.create', target: { kind: 'test_suite', id: s.id } });
      return s;
    });
    if (!suite) return sendError(reply, 409, 'name_taken');
    return reply.code(201).send({ suite });
  });

  app.put<IdParams>('/api/tests/suites/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || !getSuite(db, id)) return sendError(reply, 404, 'not_found');
    const body = suiteUpdate.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const ids = body.data.case_ids;
    if (new Set(ids).size !== ids.length) return sendError(reply, 400, 'invalid_request', 'invalid: case_ids');
    if (ids.length > SUITE_MAX_CASES) return sendError(reply, 400, 'suite_full');
    if (ids.some((caseId) => !getCase(db, caseId))) return sendError(reply, 400, 'unknown_case');
    const done = tx(db, () => {
      const r = updateSuite(db, id, body.data);
      if (r !== 'name_taken' && r.fields.length > 0) {
        recordAudit(db, { actor: auditActorOf(req.user), action: 'test_suite.update', target: { kind: 'test_suite', id }, detail: { fields: r.fields.join(',') } });
      }
      return r;
    });
    if (done === 'name_taken') return sendError(reply, 409, 'name_taken');
    return { suite: getSuite(db, id) };
  });

  app.delete<IdParams>('/api/tests/suites/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null || !getSuite(db, id)) return sendError(reply, 404, 'not_found');
    tx(db, () => {
      // Its run stops first, so the runner writes nothing after the suite is gone; the stop is audited as the stop route does.
      const running = runningRun(db);
      if (running?.suite_id === id) {
        deps.suiteRunner.stop(running.id, 'staff');
        recordAudit(db, { actor: auditActorOf(req.user), action: 'test_run.stop', target: { kind: 'test_run', id: running.id }, detail: { reason: 'staff' } });
      }
      deleteSuite(db, id);
      recordAudit(db, { actor: auditActorOf(req.user), action: 'test_suite.delete', target: { kind: 'test_suite', id } });
    });
    return { ok: true as const };
  });

  // ───── runs (admins) ─────

  app.post<IdParams>('/api/tests/suites/:id/runs', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    try {
      const run = deps.suiteRunner.start(id, auditActorOf(req.user));
      return reply.code(202).send({ run });
    } catch (err) {
      if (err instanceof RunRefused) return sendError(reply, REFUSAL_STATUS[err.code], err.code);
      throw err;
    }
  });

  // ───── model comparison (admins, FD-105) ─────

  app.get('/api/tests/models', admin, async () => ({ models: modelChoices(deps) }));

  app.post<IdParams>('/api/tests/suites/:id/compare', admin, async (req, reply) => {
    const body = compareBody.safeParse(req.body);
    if (!body.success) {
      const names = [...new Set(body.error.issues.map((i) => i.path.join('.') || 'body'))];
      return sendError(reply, 400, 'invalid_input', `invalid: ${names.join(', ')}`);
    }
    const id = intParam(req.params.id);
    try {
      // Choices before the suite, as FD-105 orders them; an id that is no number names no suite.
      if (id === null) throw new RunRefused('not_found');
      const comparison = startComparison(deps, id, body.data.a, body.data.b, auditActorOf(req.user));
      return reply.code(202).send({ comparison });
    } catch (err) {
      if (err instanceof CompareRefused) return sendError(reply, 400, err.code);
      if (err instanceof RunRefused) return sendError(reply, REFUSAL_STATUS[err.code], err.code);
      throw err;
    }
  });

  app.get<IdParams>('/api/tests/comparisons/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    const comparison = id === null ? null : getComparison(db, id);
    if (!comparison) return sendError(reply, 404, 'not_found');
    return { comparison };
  });

  app.post<IdParams>('/api/tests/runs/:id/stop', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    const run = id === null ? null : getRun(db, id);
    if (!run) return sendError(reply, 404, 'not_found');
    if (run.state !== 'running') return sendError(reply, 409, 'not_running');
    const stopped = tx(db, () => {
      const r = deps.suiteRunner.stop(run.id, 'staff');
      recordAudit(db, { actor: auditActorOf(req.user), action: 'test_run.stop', target: { kind: 'test_run', id: run.id }, detail: { reason: 'staff' } });
      return r;
    });
    return { run: stopped ?? getRun(db, run.id) };
  });
}
