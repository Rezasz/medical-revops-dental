// Answers learned from past chats (FD-171): admins scan, approve, edit and dismiss. Suggestions are rewritten from
// patients' chats, so only admins read them. Audit details carry counts and ids; log lines carry the route, the status,
// counts, ids and milliseconds — never a question, an answer or a message.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { staffIdOf } from '../auth/roles.js';
import { PAST_CHAT_ANSWER_MAX, PAST_CHAT_QUESTION_MAX } from '../contracts/knowledge.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { cleanText } from './chunk.js';
import { approveAnswer, dismissAnswer, listPastChatAnswers, pastChatsDocId, SCAN_DEADLINE_MS, ScanModelError, scanPastChats, type ScanTally } from './pastChats.js';

const oneText = (max: number) =>
  z
    .string()
    .transform((s) => cleanText(s).trim())
    .pipe(z.string().min(1).max(max));
const answerBody = z.strictObject({ question: oneText(PAST_CHAT_QUESTION_MAX), answer: oneText(PAST_CHAT_ANSWER_MAX) });

type IdParams = { Params: { id: string } };

export async function pastChatRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const admin = { preHandler: requireAdmin };
  // One scan at a time: a second would send the same patients' text to the provider while the first is still reading.
  let scanning = false;
  const logged = (route: string, status: number, started: number, extra: Record<string, number> = {}): void => {
    deps.log.info({ route, status, ms: Math.round(realNowMs() - started), ...extra }, 'past_chats');
  };

  app.get('/api/knowledge/past-chats', admin, async () => {
    const started = realNowMs();
    const lists = listPastChatAnswers(db);
    logged('GET /api/knowledge/past-chats', 200, started);
    return { ...lists, ready: deps.chatModel.ready('drafting'), doc_id: pastChatsDocId(db) };
  });

  app.post('/api/knowledge/past-chats/scan', admin, async (req, reply) => {
    const route = 'POST /api/knowledge/past-chats/scan';
    const started = realNowMs();
    if (!deps.chatModel.ready('drafting')) {
      logged(route, 409, started);
      return sendError(reply, 409, 'no_model');
    }
    if (scanning) {
      logged(route, 409, started);
      return sendError(reply, 409, 'scan_running');
    }
    scanning = true;
    // The scan stops at its deadline, or when the admin's request goes away (a closed tab), keeping what it read.
    // A request's own 'close' fires once its body is read; the response's fires before it is sent only when the client went.
    const left = new AbortController();
    const onClose = (): void => {
      if (!reply.raw.writableFinished) left.abort();
    };
    reply.raw.on('close', onClose);
    const tally: ScanTally = { read: 0, suggested: 0, skipped: 0, more: false, sent: 0 };
    let stopped = true;
    try {
      await scanPastChats(db, deps.chatModel, AbortSignal.any([left.signal, AbortSignal.timeout(SCAN_DEADLINE_MS)]), tally);
      stopped = false;
    } catch (err) {
      if (!(err instanceof ScanModelError)) throw err;
      deps.log.warn({ route, err_class: err.message }, 'past_chats_model_error');
      logged(route, 502, started, { read: tally.read, sent: tally.sent });
      return sendError(reply, 502, 'model_error');
    } finally {
      scanning = false;
      reply.raw.off('close', onClose);
      // Every scan is audited, one that stopped too: patients' text went to the model either way.
      recordAudit(db, {
        actor: auditActorOf(req.user),
        action: 'knowledge.past_chats.scan',
        detail: { read: tally.read, suggested: tally.suggested, sent: tally.sent, stopped },
      });
    }
    logged(route, 200, started, { read: tally.read, suggested: tally.suggested });
    return { read: tally.read, suggested: tally.suggested, skipped: tally.skipped, more: tally.more };
  });

  app.put<IdParams>('/api/knowledge/past-chats/:id', admin, async (req, reply) => {
    const route = 'PUT /api/knowledge/past-chats/:id';
    const started = realNowMs();
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = answerBody.safeParse(req.body);
    if (!body.success) {
      logged(route, 400, started, { answer_id: id });
      return sendError(reply, 400, 'invalid_request', `invalid: ${[...new Set(body.error.issues.map((i) => i.path.join('.') || 'body'))].join(', ')}`);
    }
    // The decision, the document's rebuild and the audit entry together: a full knowledge store rolls all of it back.
    let result;
    try {
      result = db
        .transaction(() => {
          const r = approveAnswer(db, id, body.data, staffIdOf(req.user));
          if (r === 'full') throw new KnowledgeFull();
          if (typeof r !== 'string') recordAudit(db, { actor: auditActorOf(req.user), action: 'knowledge.past_chats.approve', target: { kind: 'chat_answer', id } });
          return r;
        })
        .immediate();
    } catch (err) {
      if (!(err instanceof KnowledgeFull)) throw err;
      logged(route, 409, started, { answer_id: id });
      return sendError(reply, 409, 'knowledge_full');
    }
    if (result === 'not_found') return sendError(reply, 404, 'not_found');
    if (result === 'personal' || result === 'link' || result === 'guardrail' || result === 'empty') {
      logged(route, 400, started, { answer_id: id });
      const code = { personal: 'personal_details', link: 'link', guardrail: 'guardrail', empty: 'invalid_request' }[result];
      return sendError(reply, 400, code);
    }
    logged(route, 200, started, { answer_id: id });
    return result;
  });

  app.delete<IdParams>('/api/knowledge/past-chats/:id', admin, async (req, reply: FastifyReply) => {
    const started = realNowMs();
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const done = db
      .transaction(() => {
        const r = dismissAnswer(db, id, staffIdOf(req.user));
        if (r === 'ok') recordAudit(db, { actor: auditActorOf(req.user), action: 'knowledge.past_chats.dismiss', target: { kind: 'chat_answer', id } });
        return r;
      })
      .immediate();
    if (done === 'not_found') return sendError(reply, 404, 'not_found');
    logged('DELETE /api/knowledge/past-chats/:id', 200, started, { answer_id: id });
    return { ok: true as const };
  });
}

/** Thrown inside the approval's transaction so the decision rolls back with the rebuild that did not fit. */
class KnowledgeFull extends Error {
  override name = 'KnowledgeFull';
}
