// A lead form's submission (FD-69, spec §6.9 and §6.3 "a lead gets the assistant's first text within 60 seconds").
//
// The page holds a form token (like the slot token: its own HKDF key, `form-token`, 30 minutes of real time, at least
// 3 seconds old, bound to the form's key) and a honeypot. A submission is read against its form's fields only, then
// one IMMEDIATE transaction opens the SMS conversation (email when there is no phone), notes the values (system), adds
// `lead_received`, routes the form's team, records the attribution, writes the submission (`pending`), opens a web
// request and counts the form on the site. Two at once from one number make one conversation.
//
// Then, without waiting: an assistant form's first text, or a team form's fixed acknowledgement (the assistant then
// off on the thread), goes through the gate with `client_ref` `web:<id>`, so it is a reply to the person's own ask and
// the gate's key makes any retry the same send. A 15-second sweep sends what is still pending, until its request is
// 10 minutes old (`failed`). The values live in the note only: logs carry ids, statuses and codes.

import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { FORM_FIELDS, PRACTICE_TIME_ZONE, type Channel } from '../contracts.js';
import { addEvent, addNote, updateConversation } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import type { Env } from '../env.js';
import { conversationFor, sendThroughGate } from '../gate/gate.js';
import { sendError } from '../http.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { now as clockNow, realNowMs } from '../lib/clock.js';
import { readablePhone } from '../lib/phone.js';
import { fillTemplate } from '../lib/template.js';
import { zonedInstant } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { noStore, PAGE_KEY, PUBLIC_BODY_LIMIT } from '../site/routes.js';
import { countSite, daySalt, markOf, pageByKey, parseAttribution, practiceDay, recordAttribution } from '../site/store.js';
import { openWebRequest, webClientRef } from '../booking/webRequests.js';
import { consentText, displayName, FORM_KEY, noteBody, readSubmission, type Values } from './fields.js';
import { formById, formByKey, type FormRow } from './store.js';

/** A form token is good this long after it is issued, in real time... */
export const FORM_TOKEN_TTL_MS = 30 * 60_000;
/** ...and only once it is this old: the form was on a screen first. */
export const FORM_TOKEN_MIN_AGE_MS = 3_000;
/** A pending submission is retried until its web request is this old (practice time), then it fails. */
export const FORM_RETRY_MS = 10 * 60_000;
export const FORM_SWEEP_MS = 15_000;

/** The team form's answer, fixed. */
export const TEAM_ACK = 'Thanks, {first_name} — our {team} team will text you back during office hours. Reply STOP to opt out.';
const TEAM_ACK_NO_NAME = 'Thanks — our {team} team will text you back during office hours. Reply STOP to opt out.';

/** Limits: per IP mark 5 an hour and 20 a practice day; per number or email 3 a day; the practice 300 a day. */
const LIMITS = { ipHour: 5, ipDay: 20, addressDay: 3, practiceDay: 300 };
const SYSTEM: Actor = { kind: 'system' };
const classOf = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

// ───────────── the form token ─────────────

const tokenKey = (env: Pick<Env, 'SETTINGS_KEY'>): Buffer =>
  Buffer.from(hkdfSync('sha256', parseSettingsKey(env.SETTINGS_KEY), Buffer.alloc(0), 'form-token', 32));
const macOf = (key: Buffer, payload: string): string => createHmac('sha256', key).update(payload).digest('base64url');
const TokenPayload = z.strictObject({ key: z.string().regex(FORM_KEY), issued_ms: z.number().int().nonnegative() });

export function issueFormToken(env: Pick<Env, 'SETTINGS_KEY'>, key: string, at: number = realNowMs()): string {
  const encoded = Buffer.from(JSON.stringify({ key, issued_ms: Math.trunc(at) }), 'utf8').toString('base64url');
  return `${encoded}.${macOf(tokenKey(env), encoded)}`;
}

/** True when the token is ours, for this form, issued at least 3 seconds and under 30 minutes ago. */
export function readFormToken(env: Pick<Env, 'SETTINGS_KEY'>, token: string, key: string, at: number = realNowMs()): boolean {
  const parts = token.split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]!) || !/^[A-Za-z0-9_-]+$/.test(parts[1]!)) return false;
  const want = Buffer.from(macOf(tokenKey(env), parts[0]!));
  const got = Buffer.from(parts[1]!);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
  } catch {
    return false;
  }
  const p = TokenPayload.safeParse(parsed);
  if (!p.success || p.data.key !== key) return false;
  const age = at - p.data.issued_ms;
  return age >= FORM_TOKEN_MIN_AGE_MS && age <= FORM_TOKEN_TTL_MS;
}

// ───────────── the submission ─────────────

type TakeDeps = Pick<AppDeps, 'db' | 'env' | 'log'>;
export type Taken = { ok: true; id: number } | { ok: false; code: 'busy' };

function overLimit(deps: TakeDeps, o: { ipMark: Buffer; address: string; at: Date }): boolean {
  const { db } = deps;
  const dayStart = zonedInstant(practiceDay(o.at), '00:00', PRACTICE_TIME_ZONE).toISOString();
  const hourAgo = new Date(o.at.getTime() - 3_600_000).toISOString();
  const count = (sql: string, ...args: unknown[]): number => db.prepare(sql).pluck().get(...args) as number;
  return (
    count('SELECT count(*) FROM form_submissions WHERE ip_mark = ? AND created_at > ?', o.ipMark, hourAgo) >= LIMITS.ipHour ||
    count('SELECT count(*) FROM form_submissions WHERE ip_mark = ? AND created_at >= ?', o.ipMark, dayStart) >= LIMITS.ipDay ||
    count(
      'SELECT count(*) FROM form_submissions s JOIN conversations c ON c.id = s.conversation_id WHERE c.address = ? AND s.created_at >= ?',
      o.address,
      dayStart,
    ) >= LIMITS.addressDay ||
    count('SELECT count(*) FROM form_submissions WHERE created_at >= ?', dayStart) >= LIMITS.practiceDay
  );
}

/**
 * The submission's one transaction (exported for the race test): the conversation, its note, event and team, the
 * attribution, the submission row, its web request and the site's count. Nothing is sent here.
 */
export function takeSubmission(deps: TakeDeps, form: FormRow, values: Values, ctx: { ip: string; page_id: number | null; utm?: unknown }): Taken {
  const { db } = deps;
  const at = clockNow();
  const atIso = at.toISOString();
  const channel: Channel = values.phone !== undefined ? 'sms' : 'email';
  const address = (values.phone ?? values.email) as string;
  const ipMark = markOf(daySalt(db, practiceDay(at)), `form\n${ctx.ip}`);
  return db
    .transaction((): Taken => {
      if (overLimit(deps, { ipMark, address, at })) return { ok: false, code: 'busy' };
      const { conversation } = conversationFor(deps, { channel, address }, SYSTEM);
      addNote(db, conversation.id, noteBody(form.name, form.fields, values), SYSTEM);
      addEvent(db, conversation.id, 'lead_received', { source: 'form', form: form.key }, SYSTEM, atIso);
      const teamId = db.prepare('SELECT id FROM teams WHERE key = ?').pluck().get(form.team_key) as number | undefined;
      updateConversation(db, conversation.id, { ...(teamId !== undefined ? { team_id: teamId } : {}), ...(form.reply === 'team' ? { assistant: 'off' as const } : {}) }, SYSTEM);
      const requestId = openWebRequest(db, 'form', conversation.id);
      const id = Number(
        db
          .prepare(
            `INSERT INTO form_submissions (form_id, conversation_id, web_request_id, display_name, status, page_id, ip_mark, created_at)
             VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
          )
          .run(form.id, conversation.id, requestId, displayName(values), ctx.page_id, ipMark, atIso).lastInsertRowid,
      );
      const utm = parseAttribution(ctx.utm ?? null);
      if (Object.keys(utm).length > 0) recordAttribution(db, { source: 'form', conversation_id: conversation.id, ref: String(id), page_id: ctx.page_id, ...utm });
      countSite(db, ctx.page_id ?? 0, 'forms', at);
      return { ok: true, id };
    })
    .immediate();
}

interface PendingRow {
  id: number;
  form_id: number;
  conversation_id: number;
  web_request_id: number;
  display_name: string;
  status: string;
  request_at: string;
}

const PENDING = `SELECT s.id, s.form_id, s.conversation_id, s.web_request_id, s.display_name, s.status, w.created_at AS request_at
  FROM form_submissions s JOIN web_requests w ON w.id = s.web_request_id`;

/** The first name the listing keeps ("Maria G." → Maria); none when it kept no first name. */
function firstNameOf(display: string): string {
  if (display === 'Website visitor' || /^\p{L}\.$/u.test(display)) return '';
  return display.split(' ')[0] ?? '';
}

const inFlight = new WeakMap<object, Map<number, Promise<void>>>();

/** Sends a pending submission's text through the gate, once: a retry carries the same key, so the gate answers as before. */
export function sendSubmission(deps: AppDeps, id: number): Promise<void> {
  let flying = inFlight.get(deps.db);
  if (!flying) inFlight.set(deps.db, (flying = new Map()));
  const running = flying.get(id);
  if (running) return running;
  const p = sendOnce(deps, id).finally(() => flying.delete(id));
  flying.set(id, p);
  return p;
}

async function sendOnce(deps: AppDeps, id: number): Promise<void> {
  const { db, log } = deps;
  const s = db.prepare(`${PENDING} WHERE s.id = ? AND s.status = 'pending'`).get(id) as PendingRow | undefined;
  if (!s) return;
  const form = formById(db, s.form_id);
  if (!form) return;
  const profile = getPracticeProfile(db, log);
  const first = firstNameOf(s.display_name);
  const team = form.reply === 'team';
  const teamName = (db.prepare('SELECT name FROM teams WHERE key = ?').pluck().get(form.team_key) as string | undefined) ?? 'front desk';
  const body = team
    ? fillTemplate(first ? TEAM_ACK : TEAM_ACK_NO_NAME, { first_name: first, team: teamName })
    : fillTemplate(form.first_text, { first_name: first, practice: profile.name });
  try {
    const d = await sendThroughGate(deps, {
      conversationId: s.conversation_id,
      content: { body },
      author: team ? SYSTEM : { kind: 'assistant' },
      kind: 'proactive',
      client_ref: webClientRef(s.web_request_id),
    });
    const status = d.outcome === 'sent' ? (team ? 'with_team' : 'texted') : d.outcome === 'blocked' ? 'blocked' : 'failed';
    db.prepare("UPDATE form_submissions SET status = ? WHERE id = ? AND status = 'pending'").run(status, id);
    log.info({ submission_id: id, form_id: form.id, status, ...(d.outcome === 'blocked' ? { reason: d.reason } : {}) }, 'form submission');
  } catch (err) {
    // noqa: BLE001 — the submission stays pending and the sweep tries again under the same key. Class only.
    log.warn({ submission_id: id, err_class: classOf(err) }, 'form submission text failed');
  }
}

/** The sweep's round: pending submissions are sent, or fail once their request is 10 minutes old. */
export async function sweepForms(deps: AppDeps, now: Date): Promise<{ sent: number; failed: number }> {
  const { db } = deps;
  const rows = db.prepare(`${PENDING} WHERE s.status = 'pending' ORDER BY s.id LIMIT 100`).all() as PendingRow[];
  let sent = 0;
  let failed = 0;
  for (const s of rows) {
    if (now.getTime() - Date.parse(s.request_at) > FORM_RETRY_MS) {
      // A send in flight finishes first; only a submission still pending after it fails.
      await inFlight.get(db)?.get(s.id);
      failed += db.prepare("UPDATE form_submissions SET status = 'failed' WHERE id = ? AND status = 'pending'").run(s.id).changes;
      continue;
    }
    await sendSubmission(deps, s.id);
    sent += 1;
  }
  return { sent, failed };
}

/** The sweep every 15 seconds (startBackgroundJobs); stop() waits for a running round. */
export function startFormSweep(deps: AppDeps, everyMs = FORM_SWEEP_MS): { stop(): Promise<void> } {
  let running: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    if (running) return;
    running = sweepForms(deps, clockNow())
      .then((r) => {
        if (r.failed > 0) deps.log.info(r, 'form sweep');
      })
      .catch((err: unknown) => {
        // noqa: BLE001 — the next round tries again. Class only.
        deps.log.error({ err_class: classOf(err) }, 'form sweep failed');
      })
      .finally(() => {
        running = null;
      });
  }, everyMs);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}

// ───────────── the public routes ─────────────

export type SubmitResult = { ok: true } | { ok: false; code: 'not_found' | 'bad_request' | 'form_expired' | 'invalid' | 'consent_required' | 'busy'; fields?: string[] };

export async function submitForm(deps: AppDeps, key: string, input: unknown, ctx: { ip: string; page_id: number | null }): Promise<SubmitResult> {
  const { db, env, log } = deps;
  const form = formByKey(db, key);
  if (!form?.enabled) return { ok: false, code: 'not_found' };
  const body = (input ?? {}) as Record<string, unknown>;
  // A bot fills every field it sees; a person never sees this one.
  if (typeof body.website === 'string' && body.website !== '') return { ok: false, code: 'bad_request' };
  if (typeof body.form_token !== 'string' || !readFormToken(env, body.form_token, key)) return { ok: false, code: 'form_expired' };
  const read = readSubmission(form.fields, body, body.consent === true);
  if (!read.ok) return { ok: false, code: read.code === 'consent' ? 'consent_required' : 'invalid', fields: read.fields };
  const taken = takeSubmission(deps, form, read.values, { ...ctx, utm: body.utm });
  if (!taken.ok) return taken;
  log.info({ submission_id: taken.id, form_id: form.id, status: 'pending' }, 'form submission');
  // Without waiting: the person's page answers now; the sweep picks up anything this does not finish.
  void sendSubmission(deps, taken.id);
  return { ok: true };
}

const FORM_PARAMS = { type: 'object', required: ['key'], properties: { key: { type: 'string', pattern: FORM_KEY.source } } };
const FIELD_PROPS = Object.fromEntries(FORM_FIELDS.map((f) => [f, { type: 'string', maxLength: f === 'message' ? 2000 : 320 }]));
const SUBMIT_BODY = {
  type: 'object',
  required: ['form_token'],
  additionalProperties: false,
  properties: {
    ...FIELD_PROPS,
    form_token: { type: 'string', maxLength: 512 },
    consent: { type: 'boolean' },
    website: { type: 'string', maxLength: 200 },
    page: { type: 'string', pattern: PAGE_KEY.source },
    utm: { type: 'object' },
  },
};
const GET_LIMIT = { max: 60, timeWindow: '1 minute' };
const POST_LIMIT = { max: 20, timeWindow: '1 minute' };

export async function formsPublicRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, env, log } = deps;
  const site = { host: 'site' as const };

  app.get<{ Params: { key: string } }>(
    '/api/public/forms/:key',
    { schema: { params: FORM_PARAMS }, onSend: noStore, config: { ...site, rateLimit: GET_LIMIT } },
    async (req, reply) => {
      const form = formByKey(db, req.params.key);
      if (!form?.enabled) return sendError(reply, 404, 'not_found');
      return { name: form.name, fields: form.fields, form_token: issueFormToken(env, form.key), consent_text: consentText(getPracticeProfile(db, log).name) };
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    '/api/public/forms/:key',
    { bodyLimit: PUBLIC_BODY_LIMIT, schema: { params: FORM_PARAMS, body: SUBMIT_BODY }, onSend: noStore, config: { ...site, rateLimit: POST_LIMIT } },
    async (req, reply) => {
      const page = typeof req.body.page === 'string' ? pageByKey(db, req.body.page) : null;
      const r = await submitForm(deps, req.params.key, req.body, { ip: req.ip, page_id: page?.id ?? null });
      if (r.ok) return { ok: true as const };
      log.info({ route: 'POST /api/public/forms/:key', code: r.code, ...(r.fields ? { fields: r.fields } : {}) }, 'form submission refused');
      if (r.code === 'not_found') return sendError(reply, 404, 'not_found');
      if (r.code === 'form_expired') return sendError(reply, 410, 'form_expired');
      if (r.code === 'busy') return sendError(reply, 429, 'busy', `Too many requests — please call ${readablePhone(getPracticeProfile(db, log).phone)}.`);
      if (r.code === 'invalid') return sendError(reply, 400, 'invalid', (r.fields ?? []).join(', '));
      return sendError(reply, 400, r.code);
    },
  );
}
