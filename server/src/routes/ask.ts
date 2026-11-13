// The ⌘K assistant's API (plan FD-59): search as you type, and asking. Any signed-in user; every read goes through its
// page's own path for the asker. Asking is limited to 30 a person in 10 minutes (search is not). Nothing here is logged
// but the tool names, counts and the outcome (ask/answer.ts): never a question, an answer or a name.
// FD-60: a proposal's maker approves or declines it here. Approve's body is the token alone (strict), so a request can
// change nothing about what runs; the maker check, the kind's role and the single use are decide.ts's.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ask } from '../ask/answer.js';
import { approveProposal, declineProposal, ProposalError } from '../ask/proposals/decide.js';
import { listProposals } from '../ask/proposals/store.js';
import { isAdmin } from '../auth/roles.js';
import { searchAll } from '../ask/search.js';
import { ASK_HISTORY_MAX, ASK_LIMIT, ASK_QUESTION_MAX, ASK_TURN_MAX, SEARCH_QUERY_MAX, type SessionUser } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import { requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';

const searchQuery = z.object({ q: z.string().trim().min(1).max(SEARCH_QUERY_MAX) });
const proposalParams = z.object({ id: z.string().regex(/^[1-9]\d{0,15}$/) });
const approveBody = z.strictObject({ token: z.string().min(1).max(200) });
const proposalsQuery = z.strictObject({ before: z.string().regex(/^[1-9]\d{0,15}$/).optional() });
const askBody = z.strictObject({
  question: z.string().trim().min(1).max(ASK_QUESTION_MAX),
  history: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), text: z.string().max(ASK_TURN_MAX) })).max(ASK_HISTORY_MAX).optional(),
});

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** A sliding window of asks a person, in process and one set per app (as the playground's turn limit is). */
function createAskLimits() {
  const asked = new Map<string, number[]>();
  return {
    /** Counts an ask for the person when they are under the limit; false when they are not. Real time, never demo time. */
    take(person: string): boolean {
      const now = realNowMs();
      const recent = (asked.get(person) ?? []).filter((at) => at > now - ASK_LIMIT.window_ms);
      if (recent.length >= ASK_LIMIT.asks) {
        asked.set(person, recent);
        return false;
      }
      recent.push(now);
      asked.set(person, recent);
      return true;
    },
  };
}

const personOf = (user: SessionUser): string => (user.kind === 'staff' ? `staff:${user.staff_id}` : 'owner');

export async function askRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const guarded = { preHandler: requireUser };
  const limits = createAskLimits();
  // Closing the app ends the asks still running.
  const shutdown = new AbortController();
  app.addHook('onClose', async () => {
    shutdown.abort();
  });

  app.get('/api/ask/search', guarded, async (req, reply) => {
    const q = searchQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error);
    if (!req.user) return sendError(reply, 401, 'unauthorized');
    return { groups: searchAll(deps.db, req.user, q.data.q) };
  });

  app.post('/api/ask', guarded, async (req, reply) => {
    const body = askBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const user = req.user;
    if (!user) return sendError(reply, 401, 'unauthorized');
    // The refusal comes before anything runs: no tool is read and no model is called for the 31st ask.
    if (!limits.take(personOf(user))) return sendError(reply, 429, 'rate_limited');
    // A caller that goes away ends the ask: nobody is left to read it.
    const gone = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableEnded) gone.abort();
    };
    reply.raw.once('close', onClose);
    try {
      return { answer: await ask(deps, user, body.data, AbortSignal.any([gone.signal, shutdown.signal])) };
    } finally {
      reply.raw.off('close', onClose);
    }
  });

  /** A refusal answers its own status and code only. */
  const refused = (reply: FastifyReply, err: unknown): FastifyReply => {
    if (err instanceof ProposalError) return sendError(reply, err.status, err.code);
    throw err;
  };

  app.post('/api/ask/proposals/:id/approve', guarded, async (req, reply) => {
    const params = proposalParams.safeParse(req.params);
    if (!params.success) return invalid(reply, params.error);
    const body = approveBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const user = req.user;
    if (!user) return sendError(reply, 401, 'unauthorized');
    try {
      return { proposal: await approveProposal(deps, user, Number(params.data.id), body.data.token, shutdown.signal) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.post('/api/ask/proposals/:id/decline', guarded, async (req, reply) => {
    const params = proposalParams.safeParse(req.params);
    if (!params.success) return invalid(reply, params.error);
    const user = req.user;
    if (!user) return sendError(reply, 401, 'unauthorized');
    try {
      return { proposal: declineProposal(deps, user, Number(params.data.id)) };
    } catch (err) {
      return refused(reply, err);
    }
  });

  app.get('/api/ask/proposals', guarded, async (req, reply) => {
    const query = proposalsQuery.safeParse(req.query);
    if (!query.success) return invalid(reply, query.error);
    const user = req.user;
    if (!user) return sendError(reply, 401, 'unauthorized');
    return listProposals(deps.db, user, isAdmin(user), query.data.before === undefined ? null : Number(query.data.before));
  });
}
