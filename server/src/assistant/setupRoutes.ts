// The assistant's setup API (plan FD-40): the persona, the practice profile and the setup score. Reads need a signed-in
// user, writes an admin. A refusal names fields (and the outbound checks' keys) only, never a value, and each route's
// log line carries the route, the status and the time it took, nothing the settings hold.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { DISCLOSURE_PHRASE, PERSONA_LIMITS, type AssistantSettings, type PracticeProfile, type SetupApi } from '../contracts.js';
import { tx } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { getPracticeProfile, savePracticeProfile } from '../practice/profile.js';
import { detectOutbound } from './guardrails/detect.js';
import { DEFAULT_ASSISTANT_SETTINGS, getAssistantSettings, humanFirstName, saveAssistantSettings } from './settings.js';
import { setupScore } from './setupScore.js';

const L = PERSONA_LIMITS;
const line = (max: number) => z.string().trim().min(1).max(max);

// Tighter than the store's own limits, on purpose; `languages` is not accepted at all (it changes only through FD-43).
const personaBody = z.strictObject({
  name: line(L.name),
  job: line(L.job),
  guidelines: z.array(line(L.guideline)).min(1).max(L.guidelines),
  human_name: line(L.human_name),
  greetings: z.strictObject({ text: line(L.text), chat: line(L.chat), after_hours: line(L.after_hours) }),
});

/** The greetings that must say what the sender is (spec §11), and every greeting the outbound checks read. */
const DISCLOSING = ['text', 'chat'] as const;
const GREETINGS = ['text', 'chat', 'after_hours'] as const;

// An unknown key is named only when it is one of the settings' own fields: nothing else a caller sent is echoed.
const KNOWN_KEYS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_ASSISTANT_SETTINGS));

/** Names the fields only: what was sent, a value or an unknown key, is never echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = new Set<string>();
  for (const issue of error.issues) {
    const where = issue.path.map(String);
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) names.add(KNOWN_KEYS.has(key) && where.length === 0 ? key : where.join('.') || 'body');
    } else {
      names.add(where.join('.') || 'body');
    }
  }
  return sendError(reply, 400, 'invalid_request', `invalid: ${[...names].join(', ')}`);
}

const squash = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ');

/** Compared as stored (both sides read back through their schemas), so a resave that only trims is no change. */
const differs = (before: unknown, after: unknown): boolean => JSON.stringify(before) !== JSON.stringify(after);

export async function setupRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const reader = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };

  function done(req: FastifyRequest, route: keyof SetupApi, status: number, started: number): void {
    req.log.info({ route, status, ms: realNowMs() - started }, 'setup');
  }

  app.get('/api/assistant/settings', reader, async (req): Promise<SetupApi['GET /api/assistant/settings']['res']> => {
    const started = realNowMs();
    const settings = getAssistantSettings(db);
    done(req, 'GET /api/assistant/settings', 200, started);
    return { settings };
  });

  app.put('/api/assistant/settings', admin, async (req, reply): Promise<SetupApi['PUT /api/assistant/settings']['res'] | FastifyReply> => {
    const started = realNowMs();
    const refuse = (status: number, send: (r: FastifyReply) => FastifyReply): FastifyReply => {
      done(req, 'PUT /api/assistant/settings', status, started);
      return send(reply);
    };
    const parsed = personaBody.safeParse(req.body);
    if (!parsed.success) return refuse(400, (r) => invalid(r, parsed.error));
    const input = parsed.data;

    const lacking = DISCLOSING.filter((k) => !squash(input.greetings[k]).includes(DISCLOSURE_PHRASE)).map((k) => `greetings.${k}`);
    if (lacking.length > 0) return refuse(400, (r) => sendError(r, 400, 'greeting_disclosure', lacking.join(', ')));

    // The person-request word and the impersonation check read the NEW human contact, since that is who the greetings will name.
    const humanName = humanFirstName({ ...DEFAULT_ASSISTANT_SETTINGS, human_name: input.human_name });
    const unsafe = GREETINGS.flatMap((k) => {
      const keys = [...new Set(detectOutbound(input.greetings[k], { humanName }).map((h) => h.key))];
      return keys.length > 0 ? [`greetings.${k}: ${keys.join(', ')}`] : [];
    });
    if (unsafe.length > 0) return refuse(400, (r) => sendError(r, 400, 'greeting_unsafe', unsafe.join('; ')));

    const settings = tx(db, (): AssistantSettings => {
      const stored = getAssistantSettings(db);
      // The languages and the Spanish greetings (FD-164) are not this form's: they stay as stored.
      saveAssistantSettings(db, { ...input, languages: stored.languages, ...(stored.greetings_es ? { greetings_es: stored.greetings_es } : {}) });
      const saved = getAssistantSettings(db);
      // The key, never the value: the name and the greetings are the practice's own words.
      if (differs(stored, saved)) recordAudit(db, { actor: auditActorOf(req.user), action: 'settings.change', detail: { key: 'assistant' } });
      return saved;
    });
    done(req, 'PUT /api/assistant/settings', 200, started);
    return { settings };
  });

  app.get('/api/practice/profile', reader, async (req): Promise<SetupApi['GET /api/practice/profile']['res']> => {
    const started = realNowMs();
    const profile = getPracticeProfile(db, deps.log);
    done(req, 'GET /api/practice/profile', 200, started);
    return { profile };
  });

  app.put('/api/practice/profile', admin, async (req, reply): Promise<SetupApi['PUT /api/practice/profile']['res'] | FastifyReply> => {
    const started = realNowMs();
    let profile: PracticeProfile;
    try {
      profile = tx(db, (): PracticeProfile => {
        const stored = getPracticeProfile(db, deps.log);
        // savePracticeProfile is the validator: it throws a ZodError and saves nothing, which also leaves no audit row.
        savePracticeProfile(db, req.body as PracticeProfile);
        const saved = getPracticeProfile(db, deps.log);
        if (differs(stored, saved)) recordAudit(db, { actor: auditActorOf(req.user), action: 'settings.change', detail: { key: 'practice_profile' } });
        return saved;
      });
    } catch (err) {
      if (!(err instanceof z.ZodError)) throw err;
      done(req, 'PUT /api/practice/profile', 400, started);
      return invalid(reply, err);
    }
    done(req, 'PUT /api/practice/profile', 200, started);
    return { profile };
  });

  app.get('/api/assistant/setup-score', reader, async (req): Promise<SetupApi['GET /api/assistant/setup-score']['res']> => {
    const started = realNowMs();
    const score = setupScore(deps);
    done(req, 'GET /api/assistant/setup-score', 200, started);
    return score;
  });
}

