// The language switch's API (plan FD-43): any signed-in user reads the languages and why one cannot be switched on; an
// admin switches. A refusal carries the gate's reason and the suite's id, never its name, and each route's log line
// carries the route, the status, the error code, the gate's reason and the time it took, nothing the suites or settings hold.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf } from '../audit/index.js';
import { LANGUAGE_CHOICES, type LanguagesApi } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { LanguageError, languageStatuses, setLanguage } from './languages.js';

const CODES = LANGUAGE_CHOICES.map((c) => c.code) as [(typeof LANGUAGE_CHOICES)[number]['code'], ...(typeof LANGUAGE_CHOICES)[number]['code'][]];
const switchBody = z.strictObject({ code: z.enum(CODES), on: z.boolean() });

export async function languageRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;

  function done(req: FastifyRequest, route: keyof LanguagesApi, status: number, started: number, code: string | null = null, reason: string | null = null): void {
    req.log.info({ route, status, code, reason, ms: realNowMs() - started }, 'languages');
  }

  app.get('/api/assistant/languages', { preHandler: requireUser }, async (req): Promise<LanguagesApi['GET /api/assistant/languages']['res']> => {
    const started = realNowMs();
    const languages = languageStatuses(db);
    done(req, 'GET /api/assistant/languages', 200, started);
    return { languages };
  });

  app.put('/api/assistant/languages', { preHandler: requireAdmin }, async (req, reply): Promise<LanguagesApi['PUT /api/assistant/languages']['res'] | FastifyReply> => {
    const started = realNowMs();
    const route = 'PUT /api/assistant/languages';
    const parsed = switchBody.safeParse(req.body);
    if (!parsed.success) {
      // Names the fields only: what was sent is never echoed.
      const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'body'))];
      done(req, route, 400, started, 'invalid_request');
      return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
    }
    try {
      const languages = setLanguage(db, auditActorOf(req.user), parsed.data.code, parsed.data.on);
      done(req, route, 200, started);
      return { languages };
    } catch (err) {
      if (!(err instanceof LanguageError)) throw err;
      done(req, route, 409, started, err.code, err.block?.reason ?? null);
      // The gate's block names a suite; only its id leaves the server.
      return reply.code(409).send(err.block ? { error: err.code, reason: err.block.reason, suite_id: err.block.suite_id } : { error: err.code });
    }
  });
}
