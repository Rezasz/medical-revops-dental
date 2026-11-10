import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { PlaygroundCallResponse, PlaygroundToolsResponse, PlaygroundTranscribeResponse, ToolDef } from '../contracts.js';
import { roleContract, type ConnectorRole, type ToolInput, type ToolName } from '../connectors/roles.js';
import { getSettings } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';

const CALL_TIMEOUT_MS = 30_000;
const TRANSCRIBE_TIMEOUT_MS = 60_000;
// Same cap as a WhatsApp voice note (wa/inbound.ts); base64 makes the body about 4/3 of it.
const AUDIO_MAX_BYTES = 5 * 1024 * 1024;

const transcribeBody = z.object({
  audio_base64: z.string().min(1).max(Math.ceil((AUDIO_MAX_BYTES * 4) / 3) + 4).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'must be base64'),
  mime: z.string().max(100).regex(/^audio\/[\w.+-]+(;[^;]*)*$/, 'must be an audio type'),
});

const callBody = z.object({
  name: z.string().trim().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()),
});

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  return sendError(reply, 400, 'invalid_request', error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
}

interface PlaygroundTool {
  def: ToolDef;
  role: ConnectorRole;
  tool: string;
}

/**
 * The read tools of each role whose connector is enabled, named <role>__<tool>. Write tools are never offered here:
 * the assistant's action catalog runs them, with a dry run (FD-29).
 */
function playgroundTools(deps: AppDeps): PlaygroundTool[] {
  const out: PlaygroundTool[] = [];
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

/** Lets the admin see each role's connector and run its read tools; the AI chat itself is POST /api/playbooks/:category/test. */
export async function playgroundRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const admin = { preHandler: requireAdmin };

  app.get('/api/playground/tools', admin, async (): Promise<PlaygroundToolsResponse> => {
    const { llm_provider, llm_model } = getSettings(deps.db);
    return { llm_provider, llm_model, connectors: deps.connectors.status(), tools: playgroundTools(deps).map((t) => t.def) };
  });

  app.post(
    '/api/playground/tools/call',
    { ...admin, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply): Promise<PlaygroundCallResponse | FastifyReply> => {
      const body = callBody.safeParse(req.body);
      if (!body.success) return invalid(reply, body.error);
      // Only what the list offers: a write tool, or a tool of a role without an enabled connector, is unknown here.
      const offered = playgroundTools(deps).find((t) => t.def.name === body.data.name);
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
      recordAudit(deps.db, { actor: auditActorOf(req.user), action: 'connector.call', detail: { role, tool } });
      req.log.info({ role, tool, ok: result.ok, ...(result.ok ? {} : { code: result.code }), ms }, 'playground tool call');
      return result.ok ? { ok: true, result: JSON.stringify(result.value), ms } : { ok: false, error: result.code, ms };
    },
  );

  app.post(
    '/api/playground/transcribe',
    { ...admin, bodyLimit: 8 * 1024 * 1024, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply): Promise<PlaygroundTranscribeResponse | FastifyReply> => {
      const body = transcribeBody.safeParse(req.body);
      if (!body.success) return invalid(reply, body.error);
      const audio = Buffer.from(body.data.audio_base64, 'base64');
      if (audio.length > AUDIO_MAX_BYTES) return sendError(reply, 400, 'invalid_request', 'audio is larger than 5 MB');
      const started = realNowMs();
      try {
        const text = await deps.chatModel.transcribe(audio, body.data.mime, AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS));
        const ms = realNowMs() - started;
        // Never the transcript: it is what a person said.
        req.log.info({ ok: true, ms, bytes: audio.length }, 'playground transcription');
        return { ok: true, text, ms };
      } catch (err) {
        const ms = realNowMs() - started;
        req.log.info({ ok: false, ms, bytes: audio.length }, 'playground transcription');
        return { ok: false, error: err instanceof Error ? err.message : String(err), ms };
      }
    },
  );
}
