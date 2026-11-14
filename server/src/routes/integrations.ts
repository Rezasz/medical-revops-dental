import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { IntegrationsResponse, IntegrationToolCallResponse, IntegrationToolsResponse, IntegrationView, ToolDef } from '../contracts.js';
import { roleContract, type ConnectorRole, type ToolInput, type ToolName } from '../connectors/roles.js';
import { tx } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import {
  clearSecret,
  createIntegration,
  getIntegration,
  IntegrationNotFoundError,
  integrationRevision,
  InvalidConfigError,
  InvalidRoleError,
  listIntegrations,
  NameTakenError,
  ProviderTakenError,
  readSecret,
  recordTest,
  RoleTakenError,
  setEnabled,
  setSecret,
  UnknownProviderError,
  UnknownSecretError,
  updateIntegration,
} from '../integrations/store.js';
import { INTEGRATION_TESTERS, runIntegrationTester } from '../integrations/testing.js';
import { claimIntegration } from '../integrations/tools.js';
import { PER_USER_LIMIT } from './integrationsScreen.js';

const KEY = /^[a-z][a-z0-9_]{0,63}$/;
// Control characters, and the bidi controls that can make a name read as another (U+202E reverses what follows).
// Cc covers C0, DEL and C1; Bidi_Control every bidi control, U+061C included; Cs a lone surrogate.
const NAME_FORBIDDEN = /[\p{Cc}\p{Bidi_Control}\p{Cs}]/u;
// Checked before trim, so a control character at either edge is refused rather than quietly removed.
const name = z
  .string()
  .refine((s) => !NAME_FORBIDDEN.test(s))
  .trim()
  .min(1)
  .max(100);
const config = z.record(z.string(), z.unknown());
const createBody = z
  .object({
    kind: z.enum(['llm', 'channel', 'connector']),
    provider: z.string().regex(KEY),
    role: z.string().regex(KEY).nullable().optional(),
    name,
    config: config.optional(),
  })
  .strict();
const patchBody = z
  .object({ name: name.optional(), config: config.optional() })
  .strict()
  .refine((b) => b.name !== undefined || b.config !== undefined, 'nothing to change');
// A lone surrogate (what isWellFormed() rejects; the ES2023 lib here does not type that method) would be stored as
// U+FFFD, so the secret read back would differ from the one sent.
const LONE_SURROGATE = /\p{Cs}/u;
const CONTROL = /\p{Cc}/u;
// Edge whitespace and control characters in a key are almost always a paste slip; inner spaces (`Bearer abc`) stay.
const secretValue = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => !LONE_SURROGATE.test(v) && !CONTROL.test(v) && v === v.trim());
const secretBody = z.object({ value: secretValue }).strict();

const CALL_TIMEOUT_MS = 30_000;
const callBody = z.object({
  name: z.string().trim().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()),
});

interface ConnectorReadTool {
  def: ToolDef;
  role: ConnectorRole;
  tool: string;
}

/**
 * The read tools of each role whose connector is enabled, named <role>__<tool>. Write tools are never offered here:
 * the assistant's action catalog runs them, with a dry run (FD-29).
 */
function connectorReadTools(deps: AppDeps): ConnectorReadTool[] {
  const out: ConnectorReadTool[] = [];
  for (const status of deps.connectors.status()) {
    if (status.state === 'missing' || status.state === 'disabled') continue;
    const role = status.role as ConnectorRole;
    for (const [tool, spec] of Object.entries(roleContract(role).tools)) {
      if (spec.kind !== 'read') continue;
      const parameters = z.toJSONSchema(spec.input, { io: 'input' }) as Record<string, unknown>;
      out.push({ role, tool, def: { name: `${role}__${tool}`, description: spec.description, parameters } });
    }
  }
  return out;
}

/** Names the fields only: a body here may hold a secret, so nothing that was sent is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** The reply for a store error; anything else is rethrown. Store messages name fields and keys, never values. */
function storeError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof IntegrationNotFoundError) return sendError(reply, 404, 'not_found');
  if (err instanceof RoleTakenError) return sendError(reply, 409, 'role_taken', err.message);
  if (err instanceof ProviderTakenError) return sendError(reply, 409, 'provider_taken', err.message);
  if (err instanceof NameTakenError) return sendError(reply, 409, 'name_taken', err.message);
  if (err instanceof UnknownProviderError) return sendError(reply, 400, 'unknown_provider', err.message);
  if (err instanceof InvalidRoleError) return sendError(reply, 400, 'invalid_role', err.message);
  if (err instanceof InvalidConfigError) return sendError(reply, 400, 'invalid_config', err.message);
  if (err instanceof UnknownSecretError) return sendError(reply, 400, 'unknown_secret', err.message);
  throw err;
}

const idOf = (req: FastifyRequest): number | null => intParam((req.params as { id?: string }).id);
const secretNameOf = (req: FastifyRequest): string => (req.params as { name?: string }).name ?? '';
const target = (id: number) => ({ kind: 'integration', id });

export async function integrationRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const key = parseSettingsKey(deps.env.SETTINGS_KEY);
  /** A connector's clients and a channel's provider hold its URL and keys: after any change the next use reads the store again. */
  const reloadIfLive = (id: number): void => {
    const kind = getIntegration(db, id)?.kind;
    if (kind === 'connector') deps.connectors.reload();
    if (kind === 'channel') deps.channels.reload();
  };

  // Its own scope, for an error handler that never echoes a message: the JSON parser's message quotes the start of
  // a malformed body, which here may be a secret. Logs carry the error class only.
  await app.register(async (scope) => {
    scope.setErrorHandler((err: FastifyError, req, reply) => {
      const status = err.statusCode ?? 500;
      if (status >= 500) {
        req.log.error({ err_class: err.name }, 'integrations request failed');
        return sendError(reply, status, 'internal');
      }
      return sendError(reply, status, status === 415 ? 'unsupported_media_type' : status === 429 ? 'rate_limited' : 'bad_request');
    });

    // onRequest, not preHandler: a body from anyone but an admin is refused before it is parsed.
    const admin = { onRequest: requireAdmin };

    scope.get('/api/integrations', admin, async (): Promise<IntegrationsResponse> => ({ integrations: listIntegrations(db) }));

    scope.post('/api/integrations', admin, async (req, reply): Promise<IntegrationView | FastifyReply> => {
      const body = createBody.safeParse(req.body);
      if (!body.success) return invalid(reply, body.error);
      const input = body.data;
      try {
        const created = tx(db, () => {
          const view = createIntegration(db, { ...input, config: input.config ?? {} });
          recordAudit(db, {
            actor: auditActorOf(req.user),
            action: 'integration.create',
            target: target(view.id),
            detail: { kind: view.kind, provider: view.provider },
          });
          return view;
        });
        reloadIfLive(created.id);
        return created;
      } catch (err) {
        return storeError(reply, err);
      }
    });

    scope.patch('/api/integrations/:id', admin, async (req, reply): Promise<IntegrationView | FastifyReply> => {
      const id = idOf(req);
      if (id === null) return sendError(reply, 404, 'not_found');
      const body = patchBody.safeParse(req.body);
      if (!body.success) return invalid(reply, body.error);
      const patch = body.data;
      // Field names only: config values never reach the audit log.
      const fields = (['name', 'config'] as const).filter((f) => patch[f] !== undefined);
      try {
        const updated = tx(db, () => {
          const view = updateIntegration(db, id, patch);
          recordAudit(db, { actor: auditActorOf(req.user), action: 'integration.update', target: target(id), detail: { fields: fields.join(',') } });
          return view;
        });
        reloadIfLive(id);
        return updated;
      } catch (err) {
        return storeError(reply, err);
      }
    });

    scope.put('/api/integrations/:id/secrets/:name', admin, async (req, reply): Promise<FastifyReply> => {
      const id = idOf(req);
      if (id === null) return sendError(reply, 404, 'not_found');
      const body = secretBody.safeParse(req.body);
      if (!body.success) return invalid(reply, body.error);
      const secret = secretNameOf(req);
      try {
        tx(db, () => {
          setSecret(db, key, id, secret, body.data.value);
          // The secret's name, which the provider registry vouches for; never its value.
          recordAudit(db, { actor: auditActorOf(req.user), action: 'integration.secret_set', target: target(id), detail: { secret } });
        });
      } catch (err) {
        return storeError(reply, err);
      }
      reloadIfLive(id);
      return reply.code(204).send();
    });

    scope.delete('/api/integrations/:id/secrets/:name', admin, async (req, reply): Promise<FastifyReply> => {
      const id = idOf(req);
      if (id === null) return sendError(reply, 404, 'not_found');
      const secret = secretNameOf(req);
      try {
        tx(db, () => {
          const wasSet = getIntegration(db, id)?.secrets.some((s) => s.name === secret && s.set) ?? false;
          clearSecret(db, id, secret);
          if (wasSet) {
            recordAudit(db, { actor: auditActorOf(req.user), action: 'integration.secret_clear', target: target(id), detail: { secret } });
          }
        });
      } catch (err) {
        return storeError(reply, err);
      }
      reloadIfLive(id);
      return reply.code(204).send();
    });

    for (const enabled of [true, false]) {
      const url = `/api/integrations/:id/${enabled ? 'enable' : 'disable'}`;
      scope.post(url, admin, async (req, reply): Promise<IntegrationView | FastifyReply> => {
        const id = idOf(req);
        if (id === null) return sendError(reply, 404, 'not_found');
        try {
          const changed = tx(db, () => {
            const before = getIntegration(db, id);
            const view = setEnabled(db, id, enabled);
            if (before && before.enabled !== enabled) {
              recordAudit(db, {
                actor: auditActorOf(req.user),
                action: enabled ? 'integration.enable' : 'integration.disable',
                target: target(id),
              });
            }
            return view;
          });
          reloadIfLive(id);
          return changed;
        } catch (err) {
          return storeError(reply, err);
        }
      });
    }

    // Ten a minute per user, and one Test or Sync at a time per integration (FD-83).
    scope.post('/api/integrations/:id/test', { ...admin, config: PER_USER_LIMIT }, async (req, reply): Promise<IntegrationView | FastifyReply> => {
      const id = idOf(req);
      const view = id === null ? null : getIntegration(db, id);
      if (id === null || !view) return sendError(reply, 404, 'not_found');
      const tester = Object.hasOwn(INTEGRATION_TESTERS, view.provider) ? INTEGRATION_TESTERS[view.provider] : undefined;
      if (!tester) return sendError(reply, 409, 'no_tester');
      const release = claimIntegration(db, id);
      if (!release) return sendError(reply, 409, 'busy', 'A test or sync of this integration is running.');
      // Network work happens outside the transaction; only the outcome and its audit entry are written together.
      // Taken before the run: a secret or config change while the tester runs leaves the result unrecorded.
      const revision = integrationRevision(db, id);
      const result = await runIntegrationTester(tester, view, (name) => readSecret(db, key, id, name)).finally(release);
      try {
        return tx(db, () => {
          const tested = recordTest(db, id, result, revision);
          recordAudit(db, { actor: auditActorOf(req.user), action: 'integration.test', target: target(id), detail: { status: tested.status } });
          return tested;
        });
      } catch (err) {
        return storeError(reply, err);
      }
    });
  });

  // The connectors' read tools (FD-12), outside the scope above: they keep the app's error handler, as they had in
  // the retired playground (FD-92 moved them here). The Integrations screen gives them a UI again (FD-83).
  const admin = { preHandler: requireAdmin };

  app.get('/api/integrations/tools', admin, async (): Promise<IntegrationToolsResponse> => {
    return { connectors: deps.connectors.status(), tools: connectorReadTools(deps).map((t) => t.def) };
  });

  app.post(
    '/api/integrations/tools/call',
    { ...admin, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply): Promise<IntegrationToolCallResponse | FastifyReply> => {
      const body = callBody.safeParse(req.body);
      if (!body.success) return invalid(reply, body.error);
      // Only what the list offers: a write tool, or a tool of a role without an enabled connector, is unknown here.
      const offered = connectorReadTools(deps).find((t) => t.def.name === body.data.name);
      const client = offered ? deps.connectors.forRole(offered.role) : null;
      if (!offered || !client) return sendError(reply, 404, 'not_found', 'unknown tool');
      const { role, tool } = offered;
      const started = realNowMs();
      // The name was matched against the contract above, and the client parses the arguments by the tool's own schema.
      const name = tool as ToolName<typeof role>;
      const args = body.data.arguments as ToolInput<typeof role, typeof name>;
      // A caller that goes away ends the call: nobody is left to read its answer.
      const gone = new AbortController();
      const onClose = (): void => {
        if (!reply.raw.writableEnded) gone.abort();
      };
      reply.raw.once('close', onClose);
      const result = await client
        .call(name, args, AbortSignal.any([AbortSignal.timeout(CALL_TIMEOUT_MS), gone.signal]))
        .finally(() => reply.raw.off('close', onClose));
      const ms = realNowMs() - started;
      // The role and the tool's name only: arguments and results hold patient details.
      recordAudit(db, { actor: auditActorOf(req.user), action: 'connector.call', detail: { role, tool } });
      req.log.info({ role, tool, ok: result.ok, ...(result.ok ? {} : { code: result.code }), ms }, 'connector tool call');
      return result.ok ? { ok: true, result: JSON.stringify(result.value), ms } : { ok: false, error: result.code, ms };
    },
  );
}
