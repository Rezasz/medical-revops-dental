import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { BitrixTestResponse, CheckResult, LlmSaveResponse, SettingsResponse } from '../contracts.js';
import { getSettings, setSetting } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';
import { normalisePhone } from '../lib/phone.js';

const llmBody = z.object({
  provider: z.enum(['openai', 'deepinfra']),
  model: z.string().trim().min(1).max(200),
});
const toggleBody = z.object({ enabled: z.boolean() });
const ignoreBody = z.object({ numbers: z.array(z.string().trim().min(1).max(40)).max(1000) });

function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  return sendError(reply, 400, 'invalid_request', error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
}

export async function settingsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  // Keys are only reported as configured or not; they never leave the server.
  function view(): SettingsResponse {
    return {
      ...getSettings(deps.db),
      mcp: deps.tools.status(),
      providers_configured: { openai: !!deps.env.OPENAI_API_KEY, deepinfra: !!deps.env.DEEPINFRA_API_KEY },
    };
  }

  const admin = { preHandler: requireAdmin };

  app.get('/api/settings', admin, async (): Promise<SettingsResponse> => view());

  app.put('/api/settings/llm', admin, async (req, reply): Promise<LlmSaveResponse | FastifyReply> => {
    const body = llmBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const { provider, model } = body.data;
    // A provider or model that fails the check is not saved (spec §8).
    const check = await deps.chatModel.check(provider, model);
    if (!check.ok) return { ok: false, error: check.error };
    setSetting(deps.db, 'llm_provider', provider);
    setSetting(deps.db, 'llm_model', model);
    return { ok: true, settings: view() };
  });

  app.post('/api/settings/llm/check', admin, async (req, reply): Promise<CheckResult | FastifyReply> => {
    const body = llmBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    return deps.chatModel.check(body.data.provider, body.data.model);
  });

  app.put('/api/settings/auto-assign', admin, async (req, reply): Promise<SettingsResponse | FastifyReply> => {
    const body = toggleBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    setSetting(deps.db, 'auto_assign_round_robin', body.data.enabled);
    return view();
  });

  app.put('/api/settings/ignore-numbers', admin, async (req, reply): Promise<SettingsResponse | FastifyReply> => {
    const body = ignoreBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const numbers: string[] = [];
    const rejected: string[] = [];
    for (const raw of body.data.numbers) {
      const e164 = normalisePhone(raw);
      if (!e164) rejected.push(raw);
      else if (!numbers.includes(e164)) numbers.push(e164);
    }
    if (rejected.length) return sendError(reply, 400, 'invalid_number', `Not a valid phone number: ${rejected.join(', ')}`);
    setSetting(deps.db, 'ignore_numbers', numbers);
    return view();
  });

  app.post('/api/settings/bitrix/test', admin, async (): Promise<BitrixTestResponse> => deps.bitrix.test());
}
