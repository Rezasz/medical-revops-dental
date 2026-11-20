// The practice knowledge API (FD-39, spec §6.6 "Knowledge"). Anyone signed in reads the documents and tries a question;
// admins add, edit, review and delete. Bodies are strict schemas whose errors name fields only. Audit details carry the
// source or the changed field names; log lines carry the route, the status, document ids and milliseconds — never a
// title, a body or a question.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { staffIdOf } from '../auth/roles.js';
import { KNOWLEDGE_QUERY_MAX, type Passage } from '../contracts/knowledge.js';
import type { AppDeps } from '../deps.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';
import { realNowMs } from '../lib/clock.js';
import { pastChatsDocId } from './pastChats.js';
import { createDoc, deleteDoc, docSource, getDoc, knowledgeInput, listDocs, markReviewed, searchKnowledge, updateDoc } from './store.js';

const searchBody = z.strictObject({ q: z.string().max(KNOWLEDGE_QUERY_MAX) });

type IdParams = { Params: { id: string } };

/** Names the fields only: nothing that was sent, not even an unknown key, is echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

/** highlight()'s U+0002 … U+0003 as parts: text, never HTML. Stored text holds neither marker (cleanText). */
export function markedParts(marked: string): Passage['parts'] {
  const parts: Passage['parts'] = [];
  for (const piece of marked.split(/(\u0002[^\u0003]*\u0003)/)) {
    if (piece === '') continue;
    const hit = piece.startsWith('\u0002') && piece.endsWith('\u0003');
    parts.push({ text: hit ? piece.slice(1, -1) : piece, hit });
  }
  return parts;
}

export async function knowledgeRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db } = deps;
  const user = { preHandler: requireUser };
  const admin = { preHandler: requireAdmin };
  // IMMEDIATE takes the write lock first: a limit check and its insert cannot be split by another connection.
  const write = <T>(fn: () => T): T => db.transaction(fn).immediate();

  const logged = (route: string, status: number, started: number, ids: { doc_id?: number; doc_ids?: number[] } = {}): void => {
    deps.log.info({ route, status, ms: Math.round(realNowMs() - started), ...ids }, 'knowledge');
  };

  app.get('/api/knowledge', user, async () => {
    const started = realNowMs();
    const docs = listDocs(db);
    logged('GET /api/knowledge', 200, started);
    return { docs };
  });

  app.get<IdParams>('/api/knowledge/:id', user, async (req, reply) => {
    const started = realNowMs();
    const id = intParam(req.params.id);
    const found = id === null ? null : getDoc(db, id);
    if (!found) return sendError(reply, 404, 'not_found');
    logged('GET /api/knowledge/:id', 200, started, { doc_id: found.doc.id });
    return found;
  });

  app.post('/api/knowledge', admin, async (req, reply) => {
    const started = realNowMs();
    const body = knowledgeInput.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    // The count, the insert and its audit entry in one transaction: two adds racing the limit cannot both pass.
    const doc = write(() => {
      const made = createDoc(db, body.data, staffIdOf(req.user));
      if (made !== 'full') {
        recordAudit(db, { actor: auditActorOf(req.user), action: 'knowledge.create', target: { kind: 'knowledge', id: made.id }, detail: { source: body.data.source } });
      }
      return made;
    });
    if (doc === 'full') return sendError(reply, 409, 'knowledge_full');
    logged('POST /api/knowledge', 201, started, { doc_id: doc.id });
    return reply.code(201).send({ doc });
  });

  app.put<IdParams>('/api/knowledge/:id', admin, async (req, reply) => {
    const started = realNowMs();
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const body = knowledgeInput.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const done = write(() => {
      // The site's documents follow its published pages (FD-67): edited on the page, never here.
      if (docSource(db, id) === 'website') return 'website' as const;
      // FD-171: the past chats' answers are written from the approved answers, and edited there.
      if (pastChatsDocId(db) === id) return 'past_chats' as const;
      const r = updateDoc(db, id, body.data);
      if (r !== 'full' && r !== 'not_found' && r.fields.length > 0) {
        recordAudit(db, { actor: auditActorOf(req.user), action: 'knowledge.update', target: { kind: 'knowledge', id }, detail: { fields: r.fields.join(',') } });
      }
      return r;
    });
    if (done === 'not_found') return sendError(reply, 404, 'not_found');
    if (done === 'full') return sendError(reply, 409, 'knowledge_full');
    if (done === 'website') return sendError(reply, 409, 'website_document');
    if (done === 'past_chats') return sendError(reply, 409, 'past_chats_document');
    logged('PUT /api/knowledge/:id', 200, started, { doc_id: id });
    return { doc: done.doc };
  });

  app.post<IdParams>('/api/knowledge/:id/reviewed', admin, async (req, reply) => {
    const started = realNowMs();
    const id = intParam(req.params.id);
    const doc =
      id === null
        ? null
        : write(() => {
            const d = markReviewed(db, id);
            if (d) recordAudit(db, { actor: auditActorOf(req.user), action: 'knowledge.review', target: { kind: 'knowledge', id } });
            return d;
          });
    if (!doc) return sendError(reply, 404, 'not_found');
    logged('POST /api/knowledge/:id/reviewed', 200, started, { doc_id: doc.id });
    return { doc };
  });

  app.delete<IdParams>('/api/knowledge/:id', admin, async (req, reply) => {
    const started = realNowMs();
    const id = intParam(req.params.id);
    const deleted =
      id !== null &&
      write(() => {
        if (docSource(db, id) === 'website') return 'website' as const;
        if (pastChatsDocId(db) === id) return 'past_chats' as const;
        const gone = deleteDoc(db, id);
        if (gone) recordAudit(db, { actor: auditActorOf(req.user), action: 'knowledge.delete', target: { kind: 'knowledge', id } });
        return gone;
      });
    if (deleted === 'website') return sendError(reply, 409, 'website_document');
    if (deleted === 'past_chats') return sendError(reply, 409, 'past_chats_document');
    if (!deleted) return sendError(reply, 404, 'not_found');
    logged('DELETE /api/knowledge/:id', 200, started, { doc_id: id });
    return { ok: true as const };
  });

  // "What would the assistant read?": the same search knowledge_lookup runs, as parts for the page.
  app.post('/api/knowledge/search', user, async (req, reply) => {
    const started = realNowMs();
    const body = searchBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const passages: Passage[] = searchKnowledge(db, body.data.q).map((h) => ({ doc_id: h.doc_id, title: h.title, heading: h.heading, parts: markedParts(h.marked) }));
    logged('POST /api/knowledge/search', 200, started, { doc_ids: passages.map((p) => p.doc_id) });
    return { passages };
  });
}
