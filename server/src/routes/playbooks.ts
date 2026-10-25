import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { CATEGORY_KEY_PATTERN, MAX_LEAD_TYPES, type Category, type LeadType, type Playbook, type TestChatResponse } from '../contracts.js';
import { createPlaybook, savePlaybook } from '../ai/index.js';
import { getPlaybook, listLeadTypes, listPlaybooks } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, requireUser, sendError } from '../http.js';

const text = (max: number) => z.string().trim().min(1).max(max);

const typeFields = {
  label: text(40),
  when_to_use: text(300),
};

const newBody = z.object(typeFields);

const playbookBody = z.object({
  ...typeFields,
  active: z.boolean(),
  system_prompt: text(20_000),
  fields: z
    .array(
      z.object({
        key: z
          .string()
          .trim()
          .max(60)
          .regex(/^[a-z][a-z0-9_]*$/, 'must be snake_case'),
        label: text(120),
        required: z.boolean(),
      }),
    )
    .max(40)
    .refine((fields) => new Set(fields.map((f) => f.key)).size === fields.length, 'keys must be unique'),
  opening_message: text(4000),
  handover_message_to_lead: text(4000),
  agent_message_template: text(4000),
});

const testBody = z.object({
  playbook: playbookBody.optional(),
  transcript: z
    .array(z.object({ role: z.enum(['lead', 'ai']), text: text(4000) }))
    .min(1)
    .max(60)
    .refine((t) => t.at(-1)?.role === 'lead', 'must end with a lead message'),
  collected: z.record(z.string(), z.string().max(500)).optional(),
});

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  return sendError(reply, 400, 'invalid_request', error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
}

const KEY = new RegExp(CATEGORY_KEY_PATTERN);

function category(params: unknown): Category | null {
  const c = (params as { category?: string }).category ?? '';
  return KEY.test(c) ? c : null;
}

export async function playbookRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const admin = { preHandler: requireAdmin };

  app.get('/api/playbooks', admin, async (): Promise<Playbook[]> => listPlaybooks(deps.db));

  // Names only, for every screen that shows a lead's type; agents see them on their leads too.
  app.get('/api/categories', { preHandler: requireUser }, async (): Promise<LeadType[]> => listLeadTypes(deps.db));

  app.post('/api/playbooks', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<Playbook | FastifyReply> => {
    const body = newBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const res = createPlaybook(deps.db, body.data);
    if (!res.ok) {
      return res.error === 'too_many_types'
        ? sendError(reply, 409, 'too_many_types', `At most ${MAX_LEAD_TYPES} lead types`)
        : sendError(reply, 409, 'name_taken', 'A lead type with that name exists');
    }
    return reply.code(201).send(res.playbook);
  });

  app.put('/api/playbooks/:category', admin, async (req, reply): Promise<Playbook | FastifyReply> => {
    const c = category(req.params);
    if (!c || !getPlaybook(deps.db, c)) return sendError(reply, 404, 'not_found', 'unknown category');
    const body = playbookBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const taken = listPlaybooks(deps.db).some((p) => p.category !== c && p.label.trim().toLowerCase() === body.data.label.toLowerCase());
    if (taken) return sendError(reply, 409, 'name_taken', 'A lead type with that name exists');
    return savePlaybook(deps.db, c, body.data) ?? sendError(reply, 404, 'not_found', 'unknown category');
  });

  app.post('/api/playbooks/:category/test', admin, async (req, reply): Promise<TestChatResponse | FastifyReply> => {
    const c = category(req.params);
    if (!c || !getPlaybook(deps.db, c)) return sendError(reply, 404, 'not_found', 'unknown category');
    const body = testBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    // Through deps so the wired engine (LD-10) is used, not a module import.
    return deps.ai.testChat(c, body.data);
  });
}
