import type { BitrixClient, Lead } from '../contracts.js';
import { getAgent, getLead, getPlaybook, updateLeadFields } from '../db/index.js';
import type { AppDeps } from '../deps.js';

const CALL_TIMEOUT_MS = 15_000;
/** Retries after the first failed attempt (spec §10: "retry 3 times with backoff"). */
const RETRIES = 3;

export interface BitrixOptions {
  fetch?: typeof globalThis.fetch;
  /** Backoff wait; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

interface BitrixEnvelope {
  result?: unknown;
  error?: string;
  error_description?: string;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function createBitrixClient(deps: AppDeps, opts: BitrixOptions = {}): BitrixClient {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const inFlight = new Map<number, Promise<void>>();

  // The webhook URL embeds the secret: keep it (and its path segments) out of anything stored or shown.
  const secretParts = (() => {
    const parts = [deps.env.BITRIX_WEBHOOK_URL, deps.env.BITRIX_WEBHOOK_URL.replace(/\/$/, '')];
    try {
      for (const seg of new URL(deps.env.BITRIX_WEBHOOK_URL).pathname.split('/')) {
        if (seg && seg !== 'rest' && !/^\d+$/.test(seg)) parts.push(seg);
      }
    } catch {
      /* env is validated as a URL; nothing more to hide */
    }
    return parts;
  })();

  function scrub(err: unknown): string {
    let out = err instanceof Error ? err.message : String(err);
    for (const part of secretParts) out = out.split(part).join('[webhook]');
    return out.slice(0, 300);
  }

  async function call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(`${deps.env.BITRIX_WEBHOOK_URL}${method}.json`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (err) {
      throw new Error(`Bitrix ${method}: ${scrub(err)}`);
    }
    const text = await res.text();
    let body: BitrixEnvelope = {};
    try {
      body = JSON.parse(text) as BitrixEnvelope;
    } catch {
      /* a non-JSON body (proxy error page) is reported by status below */
    }
    if (body.error) throw new Error(`Bitrix ${method}: ${scrub(`${body.error}${body.error_description ? ` - ${body.error_description}` : ''}`)}`);
    if (!res.ok) throw new Error(`Bitrix ${method}: HTTP ${res.status}`);
    if (!('result' in body)) throw new Error(`Bitrix ${method}: unexpected response`);
    return body.result as T;
  }

  /** Runs fn, retrying with backoff (1 s, 2 s, 4 s); returns the last error message instead of throwing. */
  async function withRetries(fn: () => Promise<void>): Promise<string | null> {
    let last = '';
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (attempt > 0) await sleep(1000 * 2 ** (attempt - 1));
      try {
        await fn();
        return null;
      } catch (err) {
        last = scrub(err);
      }
    }
    return last;
  }

  function fail(leadId: number, what: string, message: string): void {
    deps.log.warn({ leadId, error: message }, `bitrix ${what} failed`);
    try {
      updateLeadFields(deps.db, leadId, { bitrix_sync_error: message });
    } catch (err) {
      deps.log.error({ leadId, err: scrub(err) }, 'could not save bitrix_sync_error');
    }
  }

  async function findOrCreate(lead: Lead, firstMessage: string | undefined): Promise<void> {
    const dup = await call<{ LEAD?: (number | string)[] } | unknown[]>('crm.duplicate.findbycomm', {
      type: 'PHONE',
      values: [lead.phone],
      entity_type: 'LEAD',
    });
    // Bitrix answers an empty array (not an object) when nothing matches.
    const existing = Array.isArray(dup) ? undefined : dup?.LEAD?.[0];
    let id: number | string;
    if (existing !== undefined) {
      id = existing;
    } else {
      const name = lead.name ?? lead.phone;
      id = await call<number | string>('crm.lead.add', {
        fields: {
          TITLE: `${lead.source} - ${name}`,
          NAME: name,
          PHONE: [{ VALUE: lead.phone, VALUE_TYPE: 'WORK' }],
          ...(lead.email ? { EMAIL: [{ VALUE: lead.email, VALUE_TYPE: 'WORK' }] } : {}),
          // No captured Bitrix source list yet: the upper-cased lead source until the admin maps real IDs.
          SOURCE_ID: lead.source.toUpperCase(),
          ...(firstMessage ? { COMMENTS: firstMessage } : {}),
        },
      });
    }
    updateLeadFields(deps.db, lead.id, { bitrix_lead_id: String(id), bitrix_sync_error: null });
  }

  function qualifiedComment(lead: Lead): string {
    const labels = new Map<string, string>();
    if (lead.category) for (const f of getPlaybook(deps.db, lead.category)?.fields ?? []) labels.set(f.key, f.label);
    const lines = ['Qualified by Lead Desk AI.'];
    if (lead.summary) lines.push('', lead.summary);
    const collected = Object.entries(lead.collected);
    if (collected.length) lines.push('', 'Collected:', ...collected.map(([k, v]) => `- ${labels.get(k) ?? k}: ${v}`));
    return lines.join('\n');
  }

  async function sendQualified(lead: Lead): Promise<void> {
    const agent = lead.agent_id ? getAgent(deps.db, lead.agent_id) : null;
    await call('crm.lead.update', {
      id: lead.bitrix_lead_id,
      fields: {
        STATUS_ID: deps.env.BITRIX_QUALIFIED_STATUS_ID,
        ...(agent?.bitrix_user_id ? { ASSIGNED_BY_ID: agent.bitrix_user_id } : {}),
      },
    });
    await call('crm.timeline.comment.add', {
      fields: { ENTITY_ID: lead.bitrix_lead_id, ENTITY_TYPE: 'lead', COMMENT: qualifiedComment(lead) },
    });
  }

  async function ensureLead(leadId: number, firstMessage?: string): Promise<void> {
    const lead = getLead(deps.db, leadId);
    // Demo leads are made up and never reach the CRM.
    if (!lead || lead.demo) return;
    if (lead.bitrix_lead_id) {
      // Retry button on a lead that was created but whose handover update failed.
      if (lead.bitrix_sync_error && lead.status === 'handed_over') return onQualified(leadId);
      if (lead.bitrix_sync_error) updateLeadFields(deps.db, leadId, { bitrix_sync_error: null });
      return;
    }
    const error = await withRetries(() => findOrCreate(lead, firstMessage));
    if (error) fail(leadId, 'ensureLead', error);
  }

  async function onQualified(leadId: number): Promise<void> {
    let lead = getLead(deps.db, leadId);
    if (!lead || lead.demo) return;
    if (!lead.bitrix_lead_id) {
      await ensureLead(leadId);
      lead = getLead(deps.db, leadId);
      if (!lead?.bitrix_lead_id) return;
    }
    const current = lead;
    const error = await withRetries(() => sendQualified(current));
    if (error) fail(leadId, 'onQualified', error);
    else if (current.bitrix_sync_error) updateLeadFields(deps.db, leadId, { bitrix_sync_error: null });
  }

  /** Serialises concurrent calls for one lead so a double trigger cannot create two Bitrix leads. */
  function once(leadId: number, fn: () => Promise<void>): Promise<void> {
    const running = inFlight.get(leadId);
    if (running) return running;
    const p = fn()
      .catch((err: unknown) => deps.log.error({ leadId, err: scrub(err) }, 'bitrix call crashed'))
      .finally(() => inFlight.delete(leadId));
    inFlight.set(leadId, p);
    return p;
  }

  return {
    call,
    ensureLead: (leadId, firstMessage) => once(leadId, () => ensureLead(leadId, firstMessage)),
    onQualified: (leadId) => once(leadId, () => onQualified(leadId)),

    async addComment(leadId, text) {
      try {
        const lead = getLead(deps.db, leadId);
        if (!lead?.bitrix_lead_id || lead.demo) return;
        await call('crm.timeline.comment.add', { fields: { ENTITY_ID: lead.bitrix_lead_id, ENTITY_TYPE: 'lead', COMMENT: text } });
      } catch (err) {
        // A missed comment is not worth a "sync failed" banner on the lead.
        deps.log.warn({ leadId, error: scrub(err) }, 'bitrix addComment failed');
      }
    },

    async test() {
      try {
        await call('crm.lead.fields', {});
        return { ok: true };
      } catch (err) {
        return { ok: false, error: scrub(err) };
      }
    },
  };
}
