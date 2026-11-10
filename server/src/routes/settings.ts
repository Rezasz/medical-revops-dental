import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { AppSettings, CheckResult, LlmSaveResponse, SettingsResponse } from '../contracts.js';
import { getSettings, setSetting, tx, type SettingKey } from '../db/index.js';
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
      connectors: deps.connectors.status(),
      providers_configured: { openai: !!deps.env.OPENAI_API_KEY, deepinfra: !!deps.env.DEEPINFRA_API_KEY },
    };
  }

  const admin = { preHandler: requireAdmin };

  /**
   * Saves settings and audits each key whose stored value changed, in one transaction. The audit entry names
   * the key only: setting values never reach the log.
   */
  function save(req: FastifyRequest, values: Partial<AppSettings>): void {
    tx(deps.db, () => {
      const current = getSettings(deps.db);
      for (const key of Object.keys(values) as SettingKey[]) {
        const value = values[key];
        if (value === undefined) continue;
        const changed = JSON.stringify(current[key]) !== JSON.stringify(value);
        setSetting(deps.db, key, value);
        if (changed) recordAudit(deps.db, { actor: auditActorOf(req.user), action: 'settings.change', detail: { key } });
      }
    });
  }

  app.get('/api/settings', admin, async (): Promise<SettingsResponse> => view());

  app.put('/api/settings/llm', admin, async (req, reply): Promise<LlmSaveResponse | FastifyReply> => {
    const body = llmBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error);
    const { provider, model } = body.data;
    // A provider or model that fails the check is not saved (spec §8).
    const check = await deps.chatModel.check(provider, model);
    if (!check.ok) return { ok: false, error: check.error };
    save(req, { llm_provider: provider, llm_model: model });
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
    save(req, { auto_assign_round_robin: body.data.enabled });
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
    save(req, { ignore_numbers: numbers });
    return view();
  });
}
