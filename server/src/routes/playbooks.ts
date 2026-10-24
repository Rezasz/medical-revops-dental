import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { CATEGORIES, type Category, type Playbook, type TestChatResponse } from '../contracts.js';
import { savePlaybook } from '../ai/index.js';
import { listPlaybooks } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';

const text = (max: number) => z.string().trim().min(1).max(max);

const playbookBody = z.object({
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

function category(params: unknown): Category | null {
  const c = (params as { category?: string }).category;
  return (CATEGORIES as readonly string[]).includes(c ?? '') ? (c as Category) : null;
}

export async function playbookRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const admin = { preHandler: requireAdmin };

  app.get('/api/playbooks', admin, async (): Promise<Playbook[]> => listPlaybooks(deps.db));

  app.put('/api/playbooks/:category', admin, async (req, reply): Promise<Playbook | FastifyReply> => {
    const c = category(req.params);
    if (!c) return sendError(reply, 404, 'not_found', 'unknown category');
    const body = playbookBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return savePlaybook(deps.db, c, body.data);
  });

  app.post('/api/playbooks/:category/test', admin, async (req, reply): Promise<TestChatResponse | FastifyReply> => {
    const c = category(req.params);
    if (!c) return sendError(reply, 404, 'not_found', 'unknown category');
    const body = testBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    // Through deps so the wired engine (LD-10) is used, not a module import.
    return deps.ai.testChat(c, body.data);
  });
}
