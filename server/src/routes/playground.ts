import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { PlaygroundCallResponse, PlaygroundToolsResponse, PlaygroundTranscribeResponse } from '../contracts.js';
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
      const started = realNowMs();
      try {
        const result = await deps.tools.call(name, body.data.arguments, AbortSignal.timeout(CALL_TIMEOUT_MS));
        const ms = realNowMs() - started;
        req.log.info({ tool: name, ok: true, ms }, 'playground tool call');
        return { ok: true, result, ms };
      } catch (err) {
        const ms = realNowMs() - started;
        // Errors from the real client are already scrubbed of server headers; they go to the admin only.
        req.log.info({ tool: name, ok: false, ms }, 'playground tool call');
        return { ok: false, error: err instanceof Error ? err.message : String(err), ms };
      }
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
