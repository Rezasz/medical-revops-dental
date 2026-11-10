import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { ConnectorErrorCode } from '../connectors/client.js';
import { PATIENT_FILTERS, PRACTICE_TIME_ZONE, type PatientRecord, type SyncResult } from '../contracts.js';
import {
  InvalidCursorError,
  LIST_LIMIT,
  listPatientConversations,
  listPatients,
  listPlans,
  listVisits,
  patientRecordOf,
  VISITS_LIMIT,
} from '../crm/queries.js';
import { getCrmPatient } from '../crm/read.js';
import { refreshPatient } from '../crm/sync.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { LocalDate } from '../integrations/contracts/pms.js';
import { now, nowMs } from '../lib/clock.js';
import { normalisePhone } from '../lib/phone.js';
import { localParts } from '../lib/time.js';

/** How long opening a record waits for its refresh before serving the mirror as it is. */
const REFRESH_WAIT_MS = 2_000;
/** A mirror younger than this is fresh without a refresh. */
const FRESH_MS = 5 * 60_000;
/** Changed in Dentrix only: the app never writes them. */
const DENTRIX_ONLY = ['first_name', 'last_name', 'date_of_birth'];
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,100}$/;

const Channel = z.enum(['sms', 'email', 'phone', 'whatsapp']);
const Language = z.enum(['en', 'es', 'fa']);

// Query strings: unknown keys are ignored; a refused value is never echoed back.
const listQuery = z.object({
  q: z.string().max(200).optional(),
  filter: z.enum(PATIENT_FILTERS).optional(),
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(LIST_LIMIT.min).max(LIST_LIMIT.max).optional(),
});
const visitsQuery = z.object({
  before: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(VISITS_LIMIT.min).max(VISITS_LIMIT.max).optional(),
});
const editBody = z.strictObject({
  phone: z.string().max(40).nullable().optional(),
  email: z.string().trim().max(200).nullable().optional(),
  preferred_channel: Channel.optional(),
  preferred_language: Language.optional(),
  contact_prefs: z.strictObject({ sms: z.boolean().optional(), email: z.boolean().optional(), phone: z.boolean().optional() }).optional(),
});
const newBody = z.strictObject({
  first_name: z.string().trim().min(1).max(100),
  last_name: z.string().trim().min(1).max(100),
  date_of_birth: LocalDate,
  phone: z.string().max(40).optional(),
  email: z.string().trim().min(1).max(200).optional(),
  preferred_channel: Channel.optional(),
  preferred_language: Language.optional(),
});

type IdParams = { Params: { id: string } };
type Section = 'record' | 'visits' | 'plans' | 'conversations';

const practiceToday = (): string => localParts(now(), PRACTICE_TIME_ZONE).date;

/** A connector failure as an answer: the code only, never what Dentrix said. */
function pmsFailure(reply: FastifyReply, code: ConnectorErrorCode): FastifyReply {
  if (code === 'not_found') return sendError(reply, 404, 'not_found');
  if (code === 'invalid_args') return sendError(reply, 400, 'invalid_args');
  if (code === 'conflict') return sendError(reply, 409, 'conflict');
  return sendError(reply, 502, 'pms_error');
}

/**
 * The patients API (spec §6.8) over the CRM mirror, for any signed-in user. Reads come from the mirror; edits go to
 * Dentrix through the pms connector and come back by refresh. Every record view is audited before it is answered;
 * the list is audited by its filter, never by the search text.
 */
export async function patientRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  // A record's refresh may outlive its answer (the open waits 2 s at most). On close every refresh started here is
  // aborted, so shutdown never waits on one, and the app closes once they have let go.
  const shutdown = new AbortController();
  const refreshing = new Set<Promise<SyncResult>>();
  app.addHook('onClose', async () => {
    shutdown.abort();
    await Promise.allSettled([...refreshing]);
  });

  function refresh(id: string, force: boolean): Promise<SyncResult> {
    const run = refreshPatient(deps, id, shutdown.signal, force ? { force: true } : {});
    refreshing.add(run);
    const done = (): void => void refreshing.delete(run);
    run.then(done, (err: unknown) => {
      done();
      deps.log.error({ patient_id: id, err_class: err instanceof Error ? err.name : 'error' }, 'patient refresh failed');
    });
    return run;
  }

  /** The refresh's result if it ends within the wait; null when it is still running (it goes on). */
  async function refreshWithin(id: string, ms: number): Promise<SyncResult | null> {
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
      timer.unref?.();
    });
    try {
      return await Promise.race([refresh(id, false).catch(() => null), waited]);
    } finally {
      clearTimeout(timer);
    }
  }

  function auditView(req: FastifyRequest, id: string, section: Section): void {
    recordAudit(db, { actor: auditActorOf(req.user), action: 'patient.view', target: { kind: 'patient', id }, detail: { section } });
  }

  /** The record from the mirror; null when the mirror does not have the patient. */
  function recordFrom(id: string, refreshed: SyncResult | null): PatientRecord | null {
    const found = patientRecordOf(db, id, practiceToday());
    if (!found) return null;
    const { synced_at, ...record } = found;
    const age = nowMs() - Date.parse(synced_at);
    const fresh = refreshed?.ok === true || (age >= 0 && age < FRESH_MS);
    return { ...record, sync: { synced_at, fresh } };
  }

  function idempotencyKey(req: FastifyRequest): string | null {
    const header = req.headers['idempotency-key'];
    if (header === undefined) return randomUUID();
    return typeof header === 'string' && IDEMPOTENCY_KEY.test(header) ? header : null;
  }

  app.get('/api/patients', { preHandler: requireUser }, async (req, reply) => {
    const query = listQuery.safeParse(req.query);
    if (!query.success) return sendError(reply, 400, 'invalid_request', 'filter, cursor or limit is not valid');
    const filter = query.data.filter ?? 'all';
    let page;
    try {
      page = listPatients(db, { ...query.data, filter }, practiceToday());
    } catch (err) {
      if (err instanceof InvalidCursorError) return sendError(reply, 400, 'invalid_cursor');
      throw err;
    }
    recordAudit(db, { actor: auditActorOf(req.user), action: 'patient.list', detail: { filter } });
    return page;
  });

  app.get<IdParams>('/api/patients/:id', { preHandler: requireUser }, async (req, reply) => {
    const { id } = req.params;
    if (!getCrmPatient(db, id)) return sendError(reply, 404, 'not_found');
    const refreshed = await refreshWithin(id, REFRESH_WAIT_MS);
    // The refresh may have found the patient gone from Dentrix.
    const record = recordFrom(id, refreshed);
    if (!record) return sendError(reply, 404, 'not_found');
    auditView(req, id, 'record');
    return record;
  });

  app.get<IdParams>('/api/patients/:id/visits', { preHandler: requireUser }, async (req, reply) => {
    const { id } = req.params;
    if (!getCrmPatient(db, id)) return sendError(reply, 404, 'not_found');
    const query = visitsQuery.safeParse(req.query);
    if (!query.success) return sendError(reply, 400, 'invalid_request', 'before or limit is not valid');
    let visits;
    try {
      visits = listVisits(db, id, practiceToday(), query.data);
    } catch (err) {
      if (err instanceof InvalidCursorError) return sendError(reply, 400, 'invalid_cursor');
      throw err;
    }
    auditView(req, id, 'visits');
    return visits;
  });

  app.get<IdParams>('/api/patients/:id/plans', { preHandler: requireUser }, async (req, reply) => {
    const { id } = req.params;
    if (!getCrmPatient(db, id)) return sendError(reply, 404, 'not_found');
    const plans = listPlans(db, id);
    auditView(req, id, 'plans');
    return { plans };
  });

  app.get<IdParams>('/api/patients/:id/conversations', { preHandler: requireUser }, async (req, reply) => {
    const { id } = req.params;
    if (!getCrmPatient(db, id)) return sendError(reply, 404, 'not_found');
    const conversations = listPatientConversations(db, id);
    auditView(req, id, 'conversations');
    return { conversations };
  });

  app.patch<IdParams>('/api/patients/:id', { preHandler: requireUser }, async (req, reply) => {
    const { id } = req.params;
    const raw: unknown = req.body;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return sendError(reply, 400, 'invalid_request', 'The body must be an object.');
    if (DENTRIX_ONLY.some((key) => Object.hasOwn(raw, key))) return sendError(reply, 400, 'dentrix_only', 'Names and date of birth are changed in Dentrix.');
    const body = editBody.safeParse(raw);
    if (!body.success) return sendError(reply, 400, 'invalid_request', 'The changes are not valid.');
    const { phone, email, preferred_channel, preferred_language, contact_prefs } = body.data;
    // update_patient sets a phone or an email; clearing one is done in Dentrix.
    if (phone === null || email === null) return sendError(reply, 400, 'dentrix_only', 'A phone or email is cleared in Dentrix.');

    const changes: { phone?: string; email?: string; preferred_channel?: typeof preferred_channel; preferred_language?: typeof preferred_language } = {};
    if (phone !== undefined) {
      const e164 = normalisePhone(phone);
      if (!e164) return sendError(reply, 400, 'invalid_request', 'The phone is not a valid number.');
      changes.phone = e164;
    }
    if (email !== undefined) changes.email = email;
    if (preferred_channel !== undefined) changes.preferred_channel = preferred_channel;
    if (preferred_language !== undefined) changes.preferred_language = preferred_language;
    const prefs = Object.entries(contact_prefs ?? {}).filter((e): e is ['sms' | 'email' | 'phone', boolean] => typeof e[1] === 'boolean');
    if (Object.keys(changes).length === 0 && prefs.length === 0) return sendError(reply, 400, 'invalid_request', 'Nothing to change.');

    const key = idempotencyKey(req);
    if (key === null) return sendError(reply, 400, 'invalid_request', 'The Idempotency-Key header is not valid.');
    if (!getCrmPatient(db, id)) return sendError(reply, 404, 'not_found');
    const pms = deps.connectors.forRole('pms');
    if (!pms) return sendError(reply, 503, 'pms_unavailable');

    // Each call has its own key derived from the request's, so a retried request repeats every call exactly.
    const written = new Set<string>();
    let failure: ConnectorErrorCode | null = null;
    if (Object.keys(changes).length > 0) {
      const result = await pms.call('update_patient', { patient_id: id, changes, idempotency_key: `${key}:update_patient` });
      if (result.ok) for (const field of Object.keys(changes)) written.add(field);
      else failure = result.code;
    }
    for (const [channel, allowed] of failure === null ? prefs : []) {
      const result = await pms.call('set_contact_preference', { patient_id: id, channel, allowed, idempotency_key: `${key}:contact_${channel}` });
      if (!result.ok) {
        failure = result.code;
        break;
      }
      written.add('contact_prefs');
    }

    // Whatever Dentrix took is audited and brought back, even when a later call failed.
    let refreshed: SyncResult | null = null;
    if (written.size > 0) {
      recordAudit(db, { actor: auditActorOf(req.user), action: 'patient.update', target: { kind: 'patient', id }, detail: { fields: [...written].sort().join(',') } });
      refreshed = await refresh(id, true).catch(() => null);
    }
    if (failure !== null) return pmsFailure(reply, failure);
    const record = recordFrom(id, refreshed);
    if (!record) return sendError(reply, 404, 'not_found');
    return record;
  });

  app.post('/api/patients', { preHandler: requireUser }, async (req, reply) => {
    const body = newBody.safeParse(req.body);
    if (!body.success) return sendError(reply, 400, 'invalid_request', 'A first name, last name and date of birth are needed.');
    const { phone, ...rest } = body.data;
    let e164: string | undefined;
    if (phone !== undefined) {
      const normalised = normalisePhone(phone);
      if (!normalised) return sendError(reply, 400, 'invalid_request', 'The phone is not a valid number.');
      e164 = normalised;
    }
    const key = idempotencyKey(req);
    if (key === null) return sendError(reply, 400, 'invalid_request', 'The Idempotency-Key header is not valid.');
    const pms = deps.connectors.forRole('pms');
    if (!pms) return sendError(reply, 503, 'pms_unavailable');

    const result = await pms.call('register_new_patient', { ...rest, ...(e164 ? { phone: e164 } : {}), idempotency_key: key });
    if (!result.ok) return pmsFailure(reply, result.code);
    const { created } = result.value;
    const id = result.value.patient.id;
    // Dentrix made the patient: that is audited before anything else can fail, since a retry by name and birth date
    // would come back as created false and never attribute the creation.
    if (created) recordAudit(db, { actor: auditActorOf(req.user), action: 'patient.create', target: { kind: 'patient', id } });
    const refreshed = await refresh(id, true).catch(() => null);
    const record = recordFrom(id, refreshed);
    // Dentrix has the patient but the mirror could not fetch them: a retry (same key, or the same name and birth date)
    // answers the same patient, so nothing is lost.
    if (!record) return sendError(reply, 502, 'pms_error');
    // A record shown for a patient who already existed is a view.
    if (!created) auditView(req, id, 'record');
    return reply.code(created ? 201 : 200).send({ patient: record, created });
  });
}
