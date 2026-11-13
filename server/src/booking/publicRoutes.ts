// Online booking's public JSON API (FD-69, D15-D17), on the site host only, never cached: the self-bookable types,
// their free times as signed slot tokens, a hold, and a hold's status. Nothing a caller reads here says whether a
// person or a number is known: a hold answers the same for a patient, a stranger and an opted-out number, and its
// status is only waiting, done or expired. The slot token lives 30 minutes of real time and must be 3 seconds old
// before it can hold (a person reads the times; a script does not). Logs carry hold ids, states and codes.

import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { whenLabel } from '../actions/slots.js';
import { PRACTICE_TIME_ZONE, type BookableType, type HoldPublicState, type HoldRequest, type PublicSlot, type SchedulingRules } from '../contracts.js';
import type { AppDeps } from '../deps.js';
import type { Env } from '../env.js';
import { sendError } from '../http.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { AppointmentType, LocalDate, LocalTime } from '../integrations/contracts/pms.js';
import { now as clockNow, realNowMs } from '../lib/clock.js';
import { readablePhone } from '../lib/phone.js';
import { addDays, localParts } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getSchedulingRules } from '../scheduling/rules.js';
import { findSlotsFor } from '../scheduling/service.js';
import { noStore, PAGE_KEY, PUBLIC_BODY_LIMIT } from '../site/routes.js';
import { pageByKey, parseAttribution } from '../site/store.js';
import { createHold, holdByPublicId, type HeldSlot } from './holds.js';
import { BirthDate, maskedPhone, MobilePhone, PersonName, usMobile } from './person.js';
import { isOnlineBookable } from './types.js';

/** A slot token is good this long after it is issued, in real time. */
export const SLOT_TOKEN_TTL_MS = 30 * 60_000;
/** ...and only once it is this old: the times were on a screen first. */
export const SLOT_TOKEN_MIN_AGE_MS = 3_000;
const MAX_SLOTS = 12;
const SPAN_DAYS = 14;
const PUBLIC_ID = /^bh_[A-Za-z0-9_-]{22}$/;

const SLOTS_LIMIT = { max: 30, timeWindow: '1 minute' };
const TYPES_LIMIT = { max: 60, timeWindow: '1 minute' };
const STATUS_LIMIT = { max: 120, timeWindow: '1 minute' };

// ───────────── the slot token ─────────────

const tokenKey = (env: Pick<Env, 'SETTINGS_KEY'>): Buffer =>
  Buffer.from(hkdfSync('sha256', parseSettingsKey(env.SETTINGS_KEY), Buffer.alloc(0), 'booking-slot', 32));
const macOf = (key: Buffer, payload: string): string => createHmac('sha256', key).update(payload).digest('base64url');

const TokenPayload = z.strictObject({
  type: AppointmentType,
  date: LocalDate,
  start: LocalTime,
  end: LocalTime,
  provider_id: z.string().min(1).max(64),
  issued_ms: z.number().int().nonnegative(),
});
export type SlotTokenPayload = z.infer<typeof TokenPayload>;

/** FD-29's shape (base64url JSON, a dot, its HMAC) under its own key; not bound to a conversation. */
export function issueSlotToken(env: Pick<Env, 'SETTINGS_KEY'>, s: HeldSlot, at: number = realNowMs()): string {
  const payload: SlotTokenPayload = { type: s.type, date: s.date, start: s.start, end: s.end, provider_id: s.provider_id, issued_ms: Math.trunc(at) };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${macOf(tokenKey(env), encoded)}`;
}

/** The slot when the token is ours, issued in the past, at least 3 seconds and under 30 minutes ago; else null. */
export function readSlotToken(env: Pick<Env, 'SETTINGS_KEY'>, token: string, at: number = realNowMs()): HeldSlot | null {
  const parts = token.split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]!) || !/^[A-Za-z0-9_-]+$/.test(parts[1]!)) return null;
  const want = Buffer.from(macOf(tokenKey(env), parts[0]!));
  const got = Buffer.from(parts[1]!);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const p = TokenPayload.safeParse(parsed);
  if (!p.success) return null;
  const age = at - p.data.issued_ms;
  if (age < 0 || age > SLOT_TOKEN_TTL_MS) return null;
  if (age < SLOT_TOKEN_MIN_AGE_MS) return null;
  return { type: p.data.type, date: p.data.date, start: p.data.start, end: p.data.end, provider_id: p.data.provider_id };
}

// ───────────── reading ─────────────

/** The types a person may book on the page: switched on by the practice and bookable without a plan. */
const selfBookable = (rules: SchedulingRules) => rules.types.filter((r) => r.self_bookable && isOnlineBookable(r.type));

/** What the page says of a hold: still waiting for its YES, done one way or another, or past its time. */
function publicState(h: { state: string; expires_at: string }): HoldPublicState {
  if (h.state === 'pending' || h.state === 'claimed') return h.state === 'pending' && Date.parse(h.expires_at) <= clockNow().getTime() ? 'expired' : 'waiting';
  return h.state === 'expired' ? 'expired' : 'done';
}

const HoldBody = z.strictObject({
  slot_token: z.string().min(1).max(512),
  first_name: PersonName,
  last_name: PersonName,
  date_of_birth: BirthDate,
  phone: MobilePhone,
  email: z.email().max(254).optional(),
  consent: z.literal(true),
  page: z.string().regex(PAGE_KEY).optional(),
  website: z.string().max(200).optional(),
  utm: z.record(z.string(), z.unknown()).optional(),
});

// The routes' own JSON schemas keep the shape; zod above reads the meaning.
const SLOTS_BODY = {
  type: 'object',
  required: ['type'],
  additionalProperties: false,
  properties: { type: { type: 'string', maxLength: 40 }, from: { type: 'string', maxLength: 10 } },
};
// A malformed id is a bad request, not an unknown hold: only a well-formed one is looked up.
const STATUS_PARAMS = { type: 'object', required: ['hold'], properties: { hold: { type: 'string', pattern: PUBLIC_ID.source } } };

export async function bookingPublicRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, env, log } = deps;
  const site = { host: 'site' as const };
  const busyMessage = (): string => `Too many requests — please call ${readablePhone(getPracticeProfile(db, log).phone)}.`;

  app.get('/api/public/booking/types', { onSend: noStore, config: { ...site, rateLimit: TYPES_LIMIT } }, async (): Promise<{ types: BookableType[]; phone: string; fictional: boolean }> => {
    const types = selfBookable(getSchedulingRules(db, log)).map((r) => ({ type: r.type, label: r.label, minutes: r.minutes, emergency: r.type === 'emergency' }));
    return { types, phone: readablePhone(getPracticeProfile(db, log).phone), fictional: env.DATA_MODE === 'fictional' };
  });

  app.post<{ Body: { type: string; from?: string } }>(
    '/api/public/booking/slots',
    { bodyLimit: PUBLIC_BODY_LIMIT, schema: { body: SLOTS_BODY }, onSend: noStore, config: { ...site, rateLimit: SLOTS_LIMIT } },
    async (req, reply) => {
      const rule = selfBookable(getSchedulingRules(db, log)).find((r) => r.type === req.body.type);
      if (!rule) return sendError(reply, 404, 'not_found');
      const today = localParts(clockNow(), PRACTICE_TIME_ZONE).date;
      if (req.body.from !== undefined && !LocalDate.safeParse(req.body.from).success) return sendError(reply, 400, 'bad_request');
      const from = req.body.from === undefined || req.body.from < today ? today : req.body.from;
      const found = await findSlotsFor(deps, { type: rule.type, from, to: addDays(from, SPAN_DAYS - 1) });
      if (!found.ok) {
        log.warn({ route: 'POST /api/public/booking/slots', code: found.code }, 'booking slots');
        return sendError(reply, 503, 'unavailable');
      }
      const slots: PublicSlot[] = found.slots.slice(0, MAX_SLOTS).map((s) => ({
        slot_token: issueSlotToken(env, { type: rule.type, date: s.date, start: s.start, end: s.end, provider_id: s.provider_id }),
        label: whenLabel(s),
        date: s.date,
      }));
      return { slots };
    },
  );

  app.post<{ Body: HoldRequest }>(
    '/api/public/booking/holds',
    { bodyLimit: PUBLIC_BODY_LIMIT, schema: { body: { type: 'object' } }, onSend: noStore, config: site },
    async (req, reply) => {
      const body = HoldBody.safeParse(req.body);
      if (!body.success) return sendError(reply, 400, 'invalid', [...new Set(body.error.issues.map((i) => String(i.path[0] ?? '')))].join(', '));
      const b = body.data;
      // A bot fills every field it sees; a person never sees this one.
      if (b.website !== undefined && b.website !== '') return sendError(reply, 400, 'bad_request');
      const slot = readSlotToken(env, b.slot_token);
      if (!slot || !selfBookable(getSchedulingRules(db, log)).some((r) => r.type === slot.type)) return sendError(reply, 410, 'slot_expired');
      const phone = usMobile(b.phone) as string;
      const page = b.page === undefined ? null : pageByKey(db, b.page);
      const made = await createHold(deps, {
        slot,
        person: { first_name: b.first_name, last_name: b.last_name, date_of_birth: b.date_of_birth, phone, ...(b.email !== undefined ? { email: b.email } : {}) },
        source: 'site',
        ip: req.ip,
        ...(page !== null ? { page_id: page.id } : {}),
        lang: 'en',
        utm: parseAttribution(b.utm ?? null),
      });
      if (!made.ok) {
        log.info({ route: 'POST /api/public/booking/holds', code: made.code }, 'booking hold');
        if (made.code === 'limit') return sendError(reply, 429, 'busy', busyMessage());
        if (made.code === 'slot_taken') return sendError(reply, 409, 'slot_taken');
        return sendError(reply, 503, 'unavailable');
      }
      // The same answer whoever the number belongs to and whatever the gate did with the text (D17).
      return { hold: made.hold.public_id, expires_at: made.hold.expires_at, masked_phone: maskedPhone(phone) };
    },
  );

  app.get<{ Params: { hold: string } }>(
    '/api/public/booking/holds/:hold',
    { schema: { params: STATUS_PARAMS }, onSend: noStore, config: { ...site, rateLimit: STATUS_LIMIT } },
    async (req, reply) => {
      const h = holdByPublicId(db, req.params.hold);
      if (!h) return sendError(reply, 404, 'not_found');
      return { state: publicState(h), label: whenLabel(h, h.lang === 'es' ? 'es' : 'en') };
    },
  );
}
