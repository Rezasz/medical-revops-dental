import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { PlaygroundCallResponse, PlaygroundToolsResponse } from '../contracts.js';
import { getSettings } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';

const CALL_TIMEOUT_MS = 30_000;

const callBody = z.object({
  name: z.string().trim().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()),
});

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  return sendError(reply, 400, 'invalid_request', error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
}

/** Lets the admin see and run exactly the tools the AI is offered; the AI chat itself is POST /api/playbooks/:category/test. */
export async function playgroundRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const admin = { preHandler: requireAdmin };

  app.get('/api/playground/tools', admin, async (): Promise<PlaygroundToolsResponse> => {
    const { llm_provider, llm_model } = getSettings(deps.db);
    return { llm_provider, llm_model, servers: deps.tools.status(), tools: deps.tools.list() };
  });

  app.post(
    '/api/playground/tools/call',
    { ...admin, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply): Promise<PlaygroundCallResponse | FastifyReply> => {
      const body = callBody.safeParse(req.body);
      if (!body.success) return invalid(reply, body.error);
      const { name } = body.data;
      // Only what list() offers: tools outside the MCP_TOOLS allowlist stay uncallable here too.
      if (!deps.tools.list().some((t) => t.name === name)) return sendError(reply, 404, 'not_found', 'unknown tool');
      const started = Date.now();
      try {
        const result = await deps.tools.call(name, body.data.arguments, AbortSignal.timeout(CALL_TIMEOUT_MS));
        const ms = Date.now() - started;
        req.log.info({ tool: name, ok: true, ms }, 'playground tool call');
        return { ok: true, result, ms };
      } catch (err) {
        const ms = Date.now() - started;
        // Errors from the real client are already scrubbed of server headers; they go to the admin only.
        req.log.info({ tool: name, ok: false, ms }, 'playground tool call');
        return { ok: false, error: err instanceof Error ? err.message : String(err), ms };
      }
    },
  );
}
