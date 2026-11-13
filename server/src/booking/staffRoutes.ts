// The Booking & forms tab's API (FD-69), on the app host: reads for any signed-in user, every write for admins.
// - settings: the visit types as online booking sees them (FD-28 owns the toggle), the embed snippet and its sites,
//   and 30 days of holds;
// - the embed's sites: FD-5's `settings.change` key `site_embed_origins` (booking/embed.ts checks each origin);
// - lead forms and their submissions (forms/store.ts), and live-chat triggers (site/triggers.ts), each write audited.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { auditActorOf, recordAudit } from '../audit/index.js';
import { PRACTICE_TIME_ZONE, type BookableType } from '../contracts.js';
import type { Db } from '../db/core.js';
import type { AppDeps } from '../deps.js';
import { createForm, listForms, listSubmissions, setFormStatus, updateForm } from '../forms/store.js';
import { intParam, requireAdmin, requireUser, sendError } from '../http.js';
import { now } from '../lib/clock.js';
import { addDays, localParts, weekdayOf, zonedInstant } from '../lib/time.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import { siteOrigin } from '../site/host.js';
import { createTrigger, deleteTrigger, listTriggers, setTriggerStatus, updateTrigger } from '../site/triggers.js';
import { getEmbedOrigins, saveEmbedOrigins } from './embed.js';
import { isOnlineBookable, NEEDS_PLAN_FIRST } from './types.js';

type SettingsType = BookableType & { self_bookable: boolean; bookable_online: boolean; note: string | null };
const PLAN_FIRST: ReadonlySet<string> = new Set(NEEDS_PLAN_FIRST);
const DAY = 86_400_000;

export const EMBED_ORIGINS_BODY = {
  type: 'object',
  required: ['origins'],
  additionalProperties: false,
  properties: { origins: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 300 } } },
};

/** What a code from a store means on the wire. */
export function sendCode(reply: FastifyReply, r: { code: string; fields?: string[]; hits?: string[]; message?: string }): FastifyReply {
  switch (r.code) {
    case 'not_found':
      return sendError(reply, 404, 'not_found');
    case 'guardrail':
      return sendError(reply, 422, 'guardrail', (r.hits ?? []).join(', '));
    case 'limit':
      return sendError(reply, 409, 'limit');
    case 'duplicate':
      return sendError(reply, 409, 'duplicate');
    case 'unknown_team':
    case 'unknown_page':
      return sendError(reply, 400, r.code);
    default:
      return sendError(reply, 400, 'invalid', r.message ?? (r.fields ?? []).join(', '));
  }
}

export interface WebsiteFacts {
  /** a published page that is not archived */
  published: boolean;
  /** a type patients may book themselves on the page */
  selfBookable: boolean;
  /** holds booked since this practice week's Monday, 00:00 */
  bookedThisWeek: number;
}

const MONDAY_FIRST = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** Today's "Website and booking" line reads these (FD-69, decision 7). */
export function websiteFacts(db: Db, at: Date): WebsiteFacts {
  const today = localParts(at, PRACTICE_TIME_ZONE).date;
  const monday = addDays(today, -MONDAY_FIRST.indexOf(weekdayOf(today) as (typeof MONDAY_FIRST)[number]));
  const since = zonedInstant(monday, '00:00', PRACTICE_TIME_ZONE).toISOString();
  return {
    published: db.prepare('SELECT 1 FROM site_pages WHERE published IS NOT NULL AND archived = 0 LIMIT 1').get() !== undefined,
    selfBookable: getSchedulingRules(db).types.some((r) => r.self_bookable && isOnlineBookable(r.type)),
    bookedThisWeek: db.prepare("SELECT count(*) FROM booking_holds WHERE state = 'booked' AND closed_at >= ?").pluck().get(since) as number,
  };
}

const STATUS_BODY = { type: 'object', required: ['enabled'], additionalProperties: false, properties: { enabled: { type: 'boolean' } } };

export async function bookingStaffRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, env, log } = deps;
  const user = { preHandler: requireUser };
  // onRequest, not preHandler: a body from anyone but an admin is refused before it is parsed (as integrations.ts).
  const admin = { onRequest: requireAdmin };
  const actorId = (u: { kind: string; staff_id?: number } | null): number | null => (u?.kind === 'staff' && typeof u.staff_id === 'number' ? u.staff_id : null);

  app.get('/api/booking/settings', user, async () => {
    const types: SettingsType[] = getSchedulingRules(db, log).types.map((r) => {
      const online = isOnlineBookable(r.type);
      return {
        type: r.type,
        label: r.label,
        minutes: r.minutes,
        emergency: r.type === 'emergency',
        self_bookable: online && r.self_bookable,
        bookable_online: online,
        note: r.type === 'emergency' ? 'From the emergency reserve, released as your schedule sets' : !online || PLAN_FIRST.has(r.type) ? 'Needs a treatment plan first' : null,
      };
    });
    const since = new Date(now().getTime() - 30 * DAY).toISOString();
    const count = (state: string): number => db.prepare('SELECT count(*) FROM booking_holds WHERE state = ? AND created_at >= ?').pluck().get(state, since) as number;
    return {
      types: [...types.filter((t) => t.bookable_online), ...types.filter((t) => !t.bookable_online)],
      embed_snippet: `<script src="${siteOrigin(env)}/embed.js" defer></script>`,
      embed_origins: getEmbedOrigins(db),
      holds_30d: { booked: count('booked'), expired: count('expired') },
    };
  });

  app.put<{ Body: { origins: string[] } }>('/api/booking/embed-origins', { onRequest: requireAdmin, schema: { body: EMBED_ORIGINS_BODY } }, async (req, reply) => {
    const r = db
      .transaction(() => {
        const saved = saveEmbedOrigins(db, req.body.origins);
        if (saved.ok && saved.changed) recordAudit(db, { actor: auditActorOf(req.user), action: 'settings.change', detail: { key: 'site_embed_origins' } });
        return saved;
      })
      .immediate();
    if (!r.ok) return sendCode(reply, r);
    return { origins: r.origins };
  });

  // ── lead forms ──
  app.get('/api/forms', user, async () => ({ forms: listForms(db, now()) }));
  app.get('/api/forms/submissions', user, async () => ({ submissions: listSubmissions(db) }));

  app.post('/api/forms', admin, async (req, reply) => {
    const r = db
      .transaction(() => {
        const made = createForm(db, req.body, actorId(req.user));
        if (made.ok) recordAudit(db, { actor: auditActorOf(req.user), action: 'form.create', target: { kind: 'form', id: made.form.id }, detail: { key: made.form.key } });
        return made;
      })
      .immediate();
    return r.ok ? { form: r.form } : sendCode(reply, r);
  });

  app.put<{ Params: { id: string } }>('/api/forms/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const r = db
      .transaction(() => {
        const edited = updateForm(db, id, req.body, actorId(req.user));
        if (edited.ok && (edited.changed?.length ?? 0) > 0) {
          recordAudit(db, { actor: auditActorOf(req.user), action: 'form.update', target: { kind: 'form', id }, detail: { fields: (edited.changed ?? []).join(',') } });
        }
        return edited;
      })
      .immediate();
    return r.ok ? { form: r.form } : sendCode(reply, r);
  });

  app.post<{ Params: { id: string }; Body: { enabled: boolean } }>('/api/forms/:id/status', { ...admin, schema: { body: STATUS_BODY } }, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const r = db
      .transaction(() => {
        const set = setFormStatus(db, id, req.body.enabled);
        if (set.ok) recordAudit(db, { actor: auditActorOf(req.user), action: req.body.enabled ? 'form.enable' : 'form.disable', target: { kind: 'form', id } });
        return set;
      })
      .immediate();
    return r.ok ? { form: r.form } : sendCode(reply, r);
  });

  // ── live-chat triggers ──
  app.get('/api/chat-triggers', user, async () => ({ triggers: listTriggers(db, now()) }));

  app.post('/api/chat-triggers', admin, async (req, reply) => {
    const r = db
      .transaction(() => {
        const made = createTrigger(db, req.body, actorId(req.user));
        if (made.ok) recordAudit(db, { actor: auditActorOf(req.user), action: 'chat_trigger.create', target: { kind: 'chat_trigger', id: made.trigger.id } });
        return made;
      })
      .immediate();
    return r.ok ? { trigger: r.trigger } : sendCode(reply, r);
  });

  app.put<{ Params: { id: string } }>('/api/chat-triggers/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const r = db
      .transaction(() => {
        const edited = updateTrigger(db, id, req.body);
        if (edited.ok && (edited.changed?.length ?? 0) > 0) {
          recordAudit(db, { actor: auditActorOf(req.user), action: 'chat_trigger.update', target: { kind: 'chat_trigger', id }, detail: { fields: (edited.changed ?? []).join(',') } });
        }
        return edited;
      })
      .immediate();
    return r.ok ? { trigger: r.trigger } : sendCode(reply, r);
  });

  app.post<{ Params: { id: string }; Body: { enabled: boolean } }>('/api/chat-triggers/:id/status', { ...admin, schema: { body: STATUS_BODY } }, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const r = db
      .transaction(() => {
        const set = setTriggerStatus(db, id, req.body.enabled);
        if (set.ok) recordAudit(db, { actor: auditActorOf(req.user), action: 'chat_trigger.status', target: { kind: 'chat_trigger', id }, detail: { enabled: req.body.enabled } });
        return set;
      })
      .immediate();
    return r.ok ? { trigger: r.trigger } : sendCode(reply, r);
  });

  app.delete<{ Params: { id: string } }>('/api/chat-triggers/:id', admin, async (req, reply) => {
    const id = intParam(req.params.id);
    if (id === null) return sendError(reply, 404, 'not_found');
    const gone = db
      .transaction(() => {
        const deleted = deleteTrigger(db, id);
        if (deleted) recordAudit(db, { actor: auditActorOf(req.user), action: 'chat_trigger.delete', target: { kind: 'chat_trigger', id } });
        return deleted;
      })
      .immediate();
    return gone ? { ok: true as const } : sendError(reply, 404, 'not_found');
  });
}
