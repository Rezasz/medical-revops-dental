import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditActorOf, recordAudit } from '../audit/index.js';
import type { AppSettings, SettingsResponse } from '../contracts.js';
import { getSettings, setSetting, tx, type SettingKey } from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { requireAdmin, sendError } from '../http.js';
import { normalisePhone } from '../lib/phone.js';

const ignoreBody = z.object({ numbers: z.array(z.string().trim().min(1).max(40)).max(1000) });

/** Names the fields only: a value that was sent is never echoed. */
function invalid(reply: FastifyReply, error: z.ZodError): FastifyReply {
  const names = [...new Set(error.issues.map((i) => i.path.join('.') || 'body'))];
  return sendError(reply, 400, 'invalid_request', `invalid: ${names.join(', ')}`);
}

export async function settingsRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  // The model keys and the model per task are the Integrations screen's (FD-83).
  function view(): SettingsResponse {
    return { ...getSettings(deps.db), connectors: deps.connectors.status() };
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
