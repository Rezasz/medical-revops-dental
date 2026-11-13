// The website's chat API (FD-67, D4): the widget's config, its posts and its polls, on the site host only.
//
// A visitor holds a token, `v1.<address>.<issued ms>.<mac>`: the address is `wc_` and 22 base64url characters (128
// bits), the mac HMAC-SHA256 under a key derived from SETTINGS_KEY (HKDF, info `webchat-token`), checked in constant
// time; a token lives 24 hours of real time and is never issued in the future. It travels in the x-chat-token header
// (polls) or the post's body, never in a URL. A post without a token is a first message: its address is derived from
// the post's client id under a second derived key, so a retried first post, whose answer was lost, lands in the same
// conversation as a duplicate rather than opening another; it is as unguessable as a random one to anyone without the
// key and the client id. That retry gets the token back only within 24 hours of the first post; later it is refused
// like an expired token.
//
// The first message goes through FD-15's handleInbound inside one IMMEDIATE transaction with the caps that refuse it,
// the chat_started event, the chat count and the attribution, so two concurrent first posts make one conversation.
// The poll reads the token's own conversation only, and only its messages: inbound, and outbound not blocked or
// failed, labelled visitor, assistant or team, never a staff name. Logs carry ids and counts, never text, tokens,
// addresses, IPs or user agents.

import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { handleInbound } from '../channels/inbound.js';
import type { ChatConfig, ChatMessageView } from '../contracts.js';
import { addEvent, assistantActive, getConversation } from '../conversations/core.js';
import type { AppDeps } from '../deps.js';
import type { Env } from '../env.js';
import { sendError } from '../http.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { now, nowIso, realNowMs } from '../lib/clock.js';
import { readablePhone } from '../lib/phone.js';
import { isOpenAt } from '../practice/hours.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getAssistantSettings } from '../assistant/settings.js';
import { noStore, PAGE_KEY, PUBLIC_BODY_LIMIT } from './routes.js';
import { countSite, daySalt, markOf, pageByKey, parseAttribution, practiceDay, recordAttribution } from './store.js';
import { isLiveTrigger, triggerFor } from './triggers.js';

/** A token's life, in real time. */
export const CHAT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
/** Per token (its conversation): inbound messages a minute and a day. */
export const CHAT_PER_MINUTE = 20;
export const CHAT_PER_DAY = 200;
/** New webchat conversations a practice day: per IP, and for the practice. */
export const CHAT_NEW_PER_IP = 30;
export const CHAT_NEW_PER_DAY = 500;
/** The assistant is typing while the visitor's latest message is younger than this. */
const TYPING_MS = 60_000;
/** Messages a poll or a post answers with, the latest. */
const THREAD_LIMIT = 50;

const TOKEN = /^v1\.(wc_[A-Za-z0-9_-]{22})\.([1-9]\d{0,15})\.([A-Za-z0-9_-]{43})$/;
const UUID = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

const derive = (env: Pick<Env, 'SETTINGS_KEY'>, info: string): Buffer =>
  Buffer.from(hkdfSync('sha256', parseSettingsKey(env.SETTINGS_KEY), Buffer.alloc(0), info, 32));
const macOf = (key: Buffer, payload: string): string => createHmac('sha256', key).update(payload).digest('base64url');

/** A token for an address (a fresh random one unless given), issued at `at` (real time, now unless given). */
export function issueChatToken(env: Pick<Env, 'SETTINGS_KEY'>, o: { at?: number; address?: string } = {}): { token: string; address: string } {
  const address = o.address ?? `wc_${randomBytes(16).toString('base64url')}`;
  const payload = `v1.${address}.${Math.trunc(o.at ?? realNowMs())}`;
  return { token: `${payload}.${macOf(derive(env, 'webchat-token'), payload)}`, address };
}

/** The token's address and issue time when its mac is ours and it is under 24 hours old; else null. Never throws. */
export function readChatToken(env: Pick<Env, 'SETTINGS_KEY'>, token: unknown, at: number = realNowMs()): { address: string; issued_ms: number } | null {
  if (typeof token !== 'string') return null;
  const m = TOKEN.exec(token);
  if (!m) return null;
  const [, address, issuedText, mac] = m as unknown as [string, string, string, string];
  const issued = Number(issuedText);
  if (!Number.isSafeInteger(issued) || issued > at || at - issued >= CHAT_TOKEN_TTL_MS) return null;
  const want = Buffer.from(macOf(derive(env, 'webchat-token'), `v1.${address}.${issuedText}`));
  const got = Buffer.from(mac);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  return { address, issued_ms: issued };
}

/** A first post's address: the client id under its own derived key, so a retry finds the same conversation. */
function addressForClient(env: Pick<Env, 'SETTINGS_KEY'>, clientId: string): string {
  return `wc_${createHmac('sha256', derive(env, 'webchat-address')).update(clientId.toLowerCase()).digest().subarray(0, 16).toString('base64url')}`;
}

const conversationOf = (deps: Pick<AppDeps, 'db'>, address: string): number | undefined =>
  deps.db.prepare("SELECT id FROM conversations WHERE kind = 'patient' AND channel = 'webchat' AND address = ?").pluck().get(address) as number | undefined;

interface ThreadRow {
  id: number;
  direction: 'in' | 'out';
  author_kind: string;
  body: string;
  created_at: string;
}

/** The thread as the visitor sees it: messages only, not blocked or failed, the latest 50 after `after`. */
export function chatThread(deps: Pick<AppDeps, 'db'>, conversationId: number, after = 0): ChatMessageView[] {
  const rows = deps.db
    .prepare(
      `SELECT id, direction, author_kind, body, created_at FROM conversation_messages
       WHERE conversation_id = ? AND kind = 'message' AND id > ?
         AND (direction = 'in' OR (direction = 'out' AND delivery NOT IN ('blocked', 'failed')))
       ORDER BY id DESC LIMIT ?`,
    )
    .all(conversationId, after, THREAD_LIMIT) as ThreadRow[];
  return rows.reverse().map((r) => ({
    id: r.id,
    from: r.direction === 'in' ? 'visitor' : r.author_kind === 'assistant' ? 'assistant' : 'team',
    text: r.body,
    at: r.created_at,
  }));
}

/** The visitor's latest message is the thread's latest, under a minute old, and the assistant would answer it. */
function typingIn(deps: Pick<AppDeps, 'db'>, conversationId: number): boolean {
  const latest = deps.db
    .prepare("SELECT direction, created_at FROM conversation_messages WHERE conversation_id = ? AND kind = 'message' ORDER BY id DESC LIMIT 1")
    .get(conversationId) as { direction: string; created_at: string } | undefined;
  if (latest?.direction !== 'in' || now().getTime() - Date.parse(latest.created_at) >= TYPING_MS) return false;
  const c = getConversation(deps.db, conversationId);
  return c !== null && assistantActive(c, nowIso());
}

export interface ChatPost {
  token?: string | undefined;
  client_id: string;
  text: string;
  page: string;
  /** the trigger whose teaser the visitor saw, if any (FD-69): kept only when it names an enabled one for the page */
  trigger_id?: number | undefined;
  utm?: unknown;
  ip: string;
}

export type ChatPostResult =
  | { ok: true; token: string; conversation_id: number; created: boolean; messages: ChatMessageView[] }
  | { ok: false; error: 'chat_expired' | 'chat_busy' | 'rate_limited' | 'not_found' };

/** A visitor's message: the token's conversation, or a new one when the caps allow. Exported for the race test. */
export function postChat(deps: AppDeps, post: ChatPost): ChatPostResult {
  const { db, env } = deps;
  let address: string;
  let token: string;
  if (post.token !== undefined) {
    const read = readChatToken(env, post.token);
    if (!read) return { ok: false, error: 'chat_expired' };
    address = read.address;
    token = post.token;
  } else {
    address = addressForClient(env, post.client_id);
    token = issueChatToken(env, { address }).token;
  }
  // 'embed' (FD-69's widget on another site) counts for the site only.
  const pageId = post.page === 'embed' ? 0 : pageByKey(db, post.page)?.id;
  if (pageId === undefined) return { ok: false, error: 'not_found' };
  const at = now();
  const providerId = `wc:${createHash('sha256').update(address + post.client_id).digest('hex').slice(0, 32)}`;

  return db
    .transaction((): ChatPostResult => {
      const existing = conversationOf(deps, address);
      const day = practiceDay(at);
      let ipMark: Buffer | null = null;
      if (existing !== undefined) {
        // A retry is answered as it was; anything new counts against the token.
        const seen = db.prepare('SELECT created_at FROM conversation_messages WHERE conversation_id = ? AND provider_message_id = ?').get(existing, providerId) as
          | { created_at: string }
          | undefined;
        // A post without a token gets its conversation's token back only within 24 hours of the post it retries, so a
        // client id never outlives the token it stood in for. That post's time is practice time, as the counts below
        // are; the demo offset moves only on fictional data (FD-58).
        if (post.token === undefined && (!seen || at.getTime() - Date.parse(seen.created_at) >= CHAT_TOKEN_TTL_MS)) return { ok: false, error: 'chat_expired' };
        if (!seen) {
          const since = (ms: number): number =>
            db
              .prepare("SELECT count(*) FROM conversation_messages WHERE conversation_id = ? AND kind = 'message' AND direction = 'in' AND created_at > ?")
              .pluck()
              .get(existing, new Date(at.getTime() - ms).toISOString()) as number;
          if (since(60_000) >= CHAT_PER_MINUTE || since(24 * 60 * 60 * 1000) >= CHAT_PER_DAY) return { ok: false, error: 'rate_limited' };
        }
      } else {
        ipMark = markOf(daySalt(db, day), `chat\n${post.ip}`);
        const fromIp = db.prepare('SELECT count(*) FROM site_chat_starts WHERE day = ? AND ip_mark = ?').pluck().get(day, ipMark) as number;
        const all = db.prepare('SELECT count(*) FROM site_chat_starts WHERE day = ?').pluck().get(day) as number;
        if (fromIp >= CHAT_NEW_PER_IP || all >= CHAT_NEW_PER_DAY) return { ok: false, error: 'chat_busy' };
      }
      const result = handleInbound(deps, {
        channel: 'webchat',
        from: address,
        // The practice's side of a website chat (channels/webchat.ts's WEBCHAT_FROM; only the registry imports a provider).
        to: 'site',
        body: post.text,
        subject: null,
        media: [],
        provider_message_id: providerId,
        received_at: at.toISOString(),
      });
      const id = result.conversation.id;
      if (result.created) {
        const trigger = post.trigger_id !== undefined && isLiveTrigger(db, post.trigger_id, pageId === 0 ? null : pageId) ? post.trigger_id : null;
        addEvent(db, id, 'chat_started', { page: post.page, trigger }, { kind: 'patient' });
        countSite(db, pageId, 'chats', at);
        db.prepare('INSERT INTO site_chat_starts (conversation_id, day, ip_mark) VALUES (?, ?, ?)').run(id, day, ipMark);
        const attribution = parseAttribution(post.utm);
        if (Object.keys(attribution).length > 0) recordAttribution(db, { source: 'chat', conversation_id: id, ref: null, page_id: pageId === 0 ? null : pageId, ...attribution });
      }
      return { ok: true, token, conversation_id: id, created: result.created, messages: chatThread(deps, id) };
    })
    .immediate();
}

const POST_BODY = {
  type: 'object',
  required: ['client_id', 'text', 'page'],
  additionalProperties: false,
  properties: {
    token: { type: 'string', maxLength: 200 },
    client_id: { type: 'string', pattern: UUID },
    text: { type: 'string', minLength: 1, maxLength: 1000 },
    page: { type: 'string', pattern: PAGE_KEY.source },
    trigger_id: { type: 'integer', minimum: 1 },
    utm: { type: 'object' },
  },
};
const POLL_QUERY = { type: 'object', properties: { after: { type: 'string', pattern: '^\\d{1,15}$' } } };
const CONFIG_QUERY = { type: 'object', required: ['page'], properties: { page: { type: 'string', pattern: PAGE_KEY.source } } };

const POST_LIMIT = { max: 60, timeWindow: '1 minute' };
const POLL_LIMIT = { max: 120, timeWindow: '1 minute' };
const CONFIG_LIMIT = { max: 60, timeWindow: '1 minute' };

export async function siteChatRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const { db, env, log } = deps;
  const site = { host: 'site' as const };

  app.get<{ Querystring: { page: string } }>(
    '/api/public/chat/config',
    { schema: { querystring: CONFIG_QUERY }, onSend: noStore, config: { ...site, rateLimit: CONFIG_LIMIT } },
    async (req): Promise<ChatConfig> => {
      const profile = getPracticeProfile(db, log);
      const { greetings } = getAssistantSettings(db);
      // 'embed' (the widget on another site) gets the every-page triggers only.
      const pageId = req.query.page === 'embed' ? null : (pageByKey(db, req.query.page)?.id ?? null);
      return {
        greeting: greetings.chat,
        after_hours: isOpenAt(now(), profile) ? null : greetings.after_hours,
        practice: profile.name,
        phone: readablePhone(profile.phone),
        trigger: triggerFor(db, pageId, now()),
        fictional: env.DATA_MODE === 'fictional',
      };
    },
  );


  app.post<{ Body: Omit<ChatPost, 'ip'> }>(
    '/api/public/chat/messages',
    { bodyLimit: PUBLIC_BODY_LIMIT, schema: { body: POST_BODY }, onSend: noStore, config: { ...site, rateLimit: POST_LIMIT } },
    async (req, reply) => {
      const started = realNowMs();
      const text = req.body.text.trim();
      if (text === '') return sendError(reply, 400, 'bad_request');
      const r = postChat(deps, { token: req.body.token, client_id: req.body.client_id, text, page: req.body.page, trigger_id: req.body.trigger_id, utm: req.body.utm, ip: req.ip });
      if (!r.ok) {
        log.info({ route: 'POST /api/public/chat/messages', error: r.error, ms: Math.round(realNowMs() - started) }, 'site_chat');
        if (r.error === 'chat_expired') return sendError(reply, 401, 'chat_expired');
        if (r.error === 'not_found') return sendError(reply, 404, 'not_found');
        if (r.error === 'rate_limited') return sendError(reply, 429, 'rate_limited');
        const phone = readablePhone(getPracticeProfile(db, log).phone);
        return sendError(reply, 429, 'chat_busy', `Chat is busy right now — please call ${phone}.`);
      }
      log.info({ route: 'POST /api/public/chat/messages', conversation_id: r.conversation_id, created: r.created, ms: Math.round(realNowMs() - started) }, 'site_chat');
      return { token: r.token, messages: r.messages };
    },
  );

  app.get<{ Querystring: { after?: string } }>(
    '/api/public/chat/messages',
    { schema: { querystring: POLL_QUERY }, onSend: noStore, config: { ...site, rateLimit: POLL_LIMIT } },
    async (req, reply) => {
      const read = readChatToken(env, req.headers['x-chat-token']);
      if (!read) return sendError(reply, 401, 'chat_expired');
      const id = conversationOf(deps, read.address);
      if (id === undefined) return { messages: [], typing: false };
      const messages = chatThread(deps, id, req.query.after === undefined ? 0 : Number(req.query.after));
      log.debug({ route: 'GET /api/public/chat/messages', conversation_id: id, messages: messages.length }, 'site_chat');
      return { messages, typing: typingIn(deps, id) };
    },
  );
}
