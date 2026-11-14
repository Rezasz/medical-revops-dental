// The Integrations screen's own routes (FD-83, spec §6.2): the catalog, the model per task with its Check, and each MCP
// connector's tools with Sync and the allow toggles. Admin only, the owner included: a new install has no staff admin
// until the owner adds one. Every write is audited with ids and keys only. The rows themselves (create, secrets,
// enable, Test) stay FD-11's routes. Logs carry the route, status, ms, integration id, provider, task and error class.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { ConnectorCallError } from '../connectors/client.js';
import { listConnectorTools } from '../connectors/registry.js';
import { isConnectorRole } from '../connectors/roles.js';
import { MODEL_TASKS, type CheckResult, type IntegrationCatalog, type LlmProvider, type ModelsView, type ToolsView } from '../contracts.js';
import { tx, type Db } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { CATEGORIES, catalogProviders, CONNECTOR_CATEGORY } from '../integrations/catalog.js';
import { parseSettingsKey, SecretOpenError } from '../integrations/crypto.js';
import { PROVIDERS } from '../integrations/providers.js';
import { getIntegration, IntegrationNotFoundError, listIntegrations, readSecret } from '../integrations/store.js';
import {
  categoryOf,
  claimIntegration,
  getTools,
  NotAConnectorError,
  NotInContractError,
  setToolAllowed,
  syncTools,
  TooManyToolsError,
  UnknownToolError,
} from '../integrations/tools.js';
import { DEFAULT_MODELS, getModelChoices, InvalidModelChoiceError, MODELS_SETTING, saveModelChoices } from '../llm/models.js';

const LLM_PROVIDERS: readonly LlmProvider[] = ['openai', 'deepinfra'];
/** A Sync's whole listing, as a Test's (FD-12's limits inside it). */
const SYNC_TIMEOUT_MS = 15_000;
/** The audit log keeps a detail of at most 64 id-like characters. */
const AUDIT_DETAIL_MAX = 64;
const MODELS_TARGET = { kind: 'settings', id: MODELS_SETTING };

/** A limit's key: the signed-in identity the audit log records, so admins behind one address are counted apart. */
export function userKey(req: FastifyRequest): string {
  const actor = auditActorOf(req.user);
  return actor.kind === 'anonymous' ? `anonymous:${req.ip}` : `${actor.kind}:${actor.id ?? ''}`;
}

/** Ten a minute per user: a model Check, a connector Test or a Sync reaches a provider. */
export const PER_USER_LIMIT = { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: userKey } };

const modelsBody = z.record(z.string(), z.unknown());
const checkBody = z.object({ task: z.enum(MODEL_TASKS) }).strict();
const allowBody = z.object({ allowed: z.boolean() }).strict();

/** The changed task keys as comma lists that each fit an audit detail. */
function taskChunks(tasks: readonly string[]): string[] {
  const chunks: string[] = [];
  for (const task of tasks) {
    const last = chunks.at(-1);
    if (last !== undefined && last.length + 1 + task.length <= AUDIT_DETAIL_MAX) chunks[chunks.length - 1] = `${last},${task}`;
    else chunks.push(task);
  }
  return chunks;
}

/** The enabled `llm` row of the provider, else null. */
function enabledLlmId(db: Db, provider: LlmProvider): number | null {
  const id = db.prepare("SELECT id FROM integrations WHERE kind = 'llm' AND provider = ? AND enabled = 1 ORDER BY id LIMIT 1").pluck().get(provider);
  return typeof id === 'number' ? id : null;
}

function modelsView(deps: AppDeps): ModelsView {
  const llm = listIntegrations(deps.db).filter((i) => i.kind === 'llm');
  return {
    choices: getModelChoices(deps.db),
    ready: Object.fromEntries(MODEL_TASKS.map((t) => [t, deps.chatModel.ready(t)])) as ModelsView['ready'],
    defaults: DEFAULT_MODELS,
    providers: LLM_PROVIDERS.map((provider) => {
      // The enabled row holds the provider's key; with none enabled, the newest one.
      const mine = llm.filter((i) => i.provider === provider).sort((a, b) => b.id - a.id);
      const shown = mine.find((i) => i.enabled) ?? mine[0];
      return {
        provider,
        label: PROVIDERS[provider]?.label ?? provider,
        key_set: shown?.secrets.some((s) => s.name === 'api_key' && s.set) ?? false,
        enabled: shown?.enabled ?? false,
      };
    }),
  };
}

/** The reply for a tools error; anything else is rethrown. No message echoes a tool name. */
function toolsError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof IntegrationNotFoundError || err instanceof NotAConnectorError || err instanceof UnknownToolError) {
    return sendError(reply, 404, 'not_found');
  }
  if (err instanceof NotInContractError) return sendError(reply, 409, 'not_in_contract', 'Not used by Medical RevOps');
  throw err;
}

const idOf = (req: FastifyRequest): number | null => intParam((req.params as { id?: string }).id);
const target = (id: number) => ({ kind: 'integration', id });

export async function integrationsScreenRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const key = parseSettingsKey(deps.env.SETTINGS_KEY);
  // onRequest, not preHandler: a body from anyone but an admin is refused before it is parsed.
  const admin = { onRequest: requireAdmin };

  function logged(req: FastifyRequest, route: string, started: number, status: number, extra: Record<string, string | number | boolean> = {}): void {
    req.log.info({ route, status, ms: realNowMs() - started, ...extra }, 'integrations screen');
  }

  app.get('/api/integrations/catalog', admin, async (): Promise<IntegrationCatalog> => {
    const views = listIntegrations(db);
    return {
      categories: CATEGORIES.map(({ key: category, label }) => ({
        key: category,
        label,
        providers: catalogProviders(category),
        rows: views.filter((v) => categoryOf(v) === category).map((v) => v.id),
      })),
      roles: deps.connectors.status().map((s) => ({ ...s, category: isConnectorRole(s.role) ? CONNECTOR_CATEGORY[s.role] : 'practice' })),
      data_mode: deps.env.DATA_MODE,
    };
  });

  app.get('/api/integrations/models', admin, async (): Promise<ModelsView> => modelsView(deps));

  app.put('/api/integrations/models', admin, async (req, reply): Promise<ModelsView | FastifyReply> => {
    const route = 'PUT /api/integrations/models';
    const started = realNowMs();
    const body = modelsBody.safeParse(req.body);
    if (!body.success) {
      logged(req, route, started, 400);
      return sendError(reply, 400, 'invalid_request', 'invalid: body');
    }
    try {
      const saved = tx(db, () => {
        const result = saveModelChoices(db, body.data);
        // The task keys only: a model's name is the admin's free text.
        for (const tasks of taskChunks(result.changed)) {
          recordAudit(db, { actor: auditActorOf(req.user), action: 'integration.models', target: MODELS_TARGET, detail: { tasks } });
        }
        return result;
      });
      logged(req, route, started, 200, { changed: saved.changed.length });
      return modelsView(deps);
    } catch (err) {
      if (!(err instanceof InvalidModelChoiceError)) throw err;
      logged(req, route, started, 400);
      // A task key the app knows is named; anything else in the body is not echoed.
      const named = (MODEL_TASKS as readonly string[]).includes(err.task) ? err.task : 'body';
      return sendError(reply, 400, 'invalid_request', `invalid: ${named}`);
    }
  });

  app.post('/api/integrations/models/check', { ...admin, config: PER_USER_LIMIT }, async (req, reply): Promise<CheckResult | FastifyReply> => {
    const route = 'POST /api/integrations/models/check';
    const started = realNowMs();
    const body = checkBody.safeParse(req.body);
    if (!body.success) {
      logged(req, route, started, 400);
      return sendError(reply, 400, 'invalid_request', 'invalid: task');
    }
    const { task } = body.data;
    const { provider, model } = getModelChoices(db)[task];
    const result = await deps.chatModel.check(provider, model);
    const status = result.ok ? 'ok' : 'error';
    const row = enabledLlmId(db, provider);
    recordAudit(db, {
      actor: auditActorOf(req.user),
      action: 'integration.models_check',
      target: row === null ? MODELS_TARGET : target(row),
      detail: { task, status },
    });
    logged(req, route, started, 200, { task, provider, ok: result.ok, ...(row === null ? {} : { integration_id: row }) });
    return result;
  });

  app.get('/api/integrations/:id/tools', admin, async (req, reply): Promise<ToolsView | FastifyReply> => {
    const id = idOf(req);
    if (id === null) return sendError(reply, 404, 'not_found');
    try {
      return getTools(db, id);
    } catch (err) {
      return toolsError(reply, err);
    }
  });

  app.post('/api/integrations/:id/tools/sync', { ...admin, config: PER_USER_LIMIT }, async (req, reply): Promise<ToolsView | FastifyReply> => {
    const route = 'POST /api/integrations/:id/tools/sync';
    const started = realNowMs();
    const id = idOf(req);
    const view = id === null ? null : getIntegration(db, id);
    if (id === null || !view || view.kind !== 'connector' || view.provider !== 'mcp' || !isConnectorRole(view.role)) {
      return sendError(reply, 404, 'not_found');
    }
    const release = claimIntegration(db, id);
    if (!release) {
      logged(req, route, started, 409, { integration_id: id, code: 'busy' });
      return sendError(reply, 409, 'busy', 'A test or sync of this connector is running.');
    }
    const audit = (count: number, status: 'ok' | 'error'): void =>
      recordAudit(db, { actor: auditActorOf(req.user), action: 'integration.tools_sync', target: target(id), detail: { count, status } });
    try {
      let listed: { name: string; inputSchema: unknown }[];
      try {
        listed = await listConnectorTools(view, (name) => readSecret(db, key, id, name), AbortSignal.timeout(SYNC_TIMEOUT_MS));
      } catch (err) {
        // The connector's code, or the class of a saved header that does not open; never a message.
        const code = err instanceof ConnectorCallError ? err.code : err instanceof SecretOpenError ? 'SecretOpenError' : 'unavailable';
        audit(0, 'error');
        logged(req, route, started, 502, { integration_id: id, code });
        return sendError(reply, 502, code);
      }
      try {
        const synced = tx(db, () => {
          const result = syncTools(db, id, listed, new Date(realNowMs()));
          audit(result.rows.length, 'ok');
          return result;
        });
        deps.connectors.reload();
        logged(req, route, started, 200, { integration_id: id, count: synced.rows.length });
        return synced;
      } catch (err) {
        if (!(err instanceof TooManyToolsError)) return toolsError(reply, err);
        audit(0, 'error');
        logged(req, route, started, 422, { integration_id: id, code: 'too_many_tools' });
        return sendError(reply, 422, 'too_many_tools', 'The server lists more than 200 tools.');
      }
    } finally {
      release();
    }
  });

  app.put('/api/integrations/:id/tools/:tool', admin, async (req, reply): Promise<ToolsView | FastifyReply> => {
    const route = 'PUT /api/integrations/:id/tools/:tool';
    const started = realNowMs();
    const id = idOf(req);
    if (id === null) return sendError(reply, 404, 'not_found');
    const tool = (req.params as { tool?: string }).tool ?? '';
    const body = allowBody.safeParse(req.body);
    if (!body.success) return sendError(reply, 400, 'invalid_request', 'invalid: allowed');
    const { allowed } = body.data;
    try {
      const changed = tx(db, () => {
        const before = getTools(db, id).rows.find((r) => r.tool === tool)?.allowed;
        const result = setToolAllowed(db, id, tool, allowed);
        // setToolAllowed let it through, so the name is a contract tool's: an id-like key, never server text.
        if (before !== allowed) {
          recordAudit(db, { actor: auditActorOf(req.user), action: allowed ? 'integration.tool_allow' : 'integration.tool_block', target: target(id), detail: { tool } });
        }
        return result;
      });
      deps.connectors.reload();
      logged(req, route, started, 200, { integration_id: id, allowed });
      return changed;
    } catch (err) {
      return toolsError(reply, err);
    }
  });
}
