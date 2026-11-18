import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, captureLogger, fakeChatModel, seedAgent, testEnv, tmpDb, type TestApp, type TmpDb } from '../../test/helpers.js';
import { createAssistantEngine } from '../assistant/engine.js';
import { ScenarioInput, upsertScenario } from '../assistant/scenarios.js';
import { inboundIdle } from '../channels/inbound.js';
import { DEFAULT_ASSISTANT_SETTINGS } from '../assistant/settings.js';
import type { ChatMessageView } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { setClockForTests } from '../lib/clock.js';
import { CHAT_TOKEN_TTL_MS, issueChatToken, readChatToken } from './chat.js';
import { seedSite } from './seed.js';

const SITE = 'site.prima.example.test';
const ORIGIN = `https://${SITE}`;
const T0 = Date.parse('2026-11-10T10:00:00-07:00'); // a Tuesday, open
const BUSY = 'Chat is busy right now — please call (602) 555-0100.';
const CLICK = 'mrc_AbCdEfGhIjKlMnOpQrStUv';

let clockMs = T0;
let t: TestApp | null = null;
let tmp: TmpDb | null = null;
afterEach(async () => {
  setClockForTests(null);
  await t?.cleanup();
  t = null;
  tmp?.cleanup();
  tmp = null;
});

async function app(o: { log?: ReturnType<typeof captureLogger> } = {}): Promise<TestApp> {
  clockMs = T0;
  setClockForTests(() => clockMs);
  t = await buildTestApp(o.log ? { log: o.log.log } : {});
  seedSite(t.db);
  t.deps.channels.reload();
  return t;
}

interface Post {
  token?: string;
  client_id?: string;
  text?: string;
  page?: string;
  utm?: unknown;
}
const post = (a: TestApp, body: Post, o: { ip?: string; origin?: string } = {}): Promise<LightMyRequestResponse> =>
  a.app.inject({
    method: 'POST',
    url: '/api/public/chat/messages',
    headers: { host: SITE, origin: o.origin ?? ORIGIN, 'user-agent': 'Mozilla/5.0 (Macintosh)' },
    remoteAddress: o.ip ?? '203.0.113.7',
    payload: { client_id: randomUUID(), text: 'Do you take new patients?', page: 'home', ...body },
  });
const poll = (a: TestApp, token: string | null, after?: number, ip = '203.0.113.7'): Promise<LightMyRequestResponse> =>
  a.app.inject({
    method: 'GET',
    url: `/api/public/chat/messages${after === undefined ? '' : `?after=${after}`}`,
    headers: { host: SITE, ...(token === null ? {} : { 'x-chat-token': token }) },
    remoteAddress: ip,
  });
const tokenOf = (res: LightMyRequestResponse): string => res.json<{ token: string }>().token;
const addressOf = (token: string): string => token.split('.')[1] ?? '';
const count = (a: TestApp, sql: string, ...args: unknown[]): number => a.db.prepare(sql).pluck().get(...args) as number;

/** A scripted assistant: one 'auto' scenario the classifier picks, a clean check, and the given reply. */
function scriptedAssistant(a: TestApp, reply: string): void {
  createTeam(a.db, { key: 'front_office', name: 'Front office' });
  upsertScenario(
    a.db,
    ScenarioInput.parse({ key: 'practice_question', title: 'Practice question', when_applies: 'A general question about the practice.', steps: '1. Answer it plainly.', policy: 'auto', team_key: 'front_office' }),
  );
  a.deps.chatModel = fakeChatModel(async (req) => {
    const system = req.messages[0]?.content ?? '';
    if (system.startsWith('You sort the new messages')) {
      const flags = { emergency: false, money: false, clinical: false, prescription: false, complaint: false, person: false, opt_out: false };
      return { content: JSON.stringify({ scenario_key: 'practice_question', confidence: 'high', language: 'en', reason: 'fits', flags, summary: 'Asks a question.' }), tool_calls: [] };
    }
    if (system.startsWith('You check a reply')) {
      return { content: JSON.stringify({ price: false, diagnosis: false, necessity: false, guarantee: false, impersonation: false, claims_action: false }), tool_calls: [] };
    }
    return { content: reply, tool_calls: [] };
  });
}

describe('the chat API', () => {
  it('a first message opens one webchat conversation, a chat_started event and a chat count; a retry with the same client id adds nothing', async () => {
    const a = await app();
    const clientId = randomUUID();
    const body = { client_id: clientId, text: '  Do you take new patients?  ', page: 'new_patients', utm: { utm_source: 'google', utm_campaign: 'spring_2026', utm_medium: 'bad value!', click_id: CLICK } };
    const first = await post(a, body);
    expect([first.statusCode, first.headers['cache-control']]).toEqual([200, 'no-store']);
    const token = tokenOf(first);
    expect(token).toMatch(/^v1\.wc_[A-Za-z0-9_-]{22}\.\d{13}\.[A-Za-z0-9_-]{43}$/);
    const messages = first.json<{ messages: ChatMessageView[] }>().messages;
    expect(messages.map((m) => [m.from, m.text])).toEqual([['visitor', 'Do you take new patients?']]);

    const convs = a.db.prepare("SELECT id, address FROM conversations WHERE channel = 'webchat'").all() as { id: number; address: string }[];
    expect(convs.map((c) => c.address)).toEqual([addressOf(token)]);
    const id = convs[0]!.id;
    expect(a.db.prepare("SELECT detail FROM conversation_events WHERE conversation_id = ? AND type = 'chat_started'").pluck().all(id)).toEqual([
      JSON.stringify({ page: 'new_patients', trigger: null }),
    ]);
    const pageId = count(a, "SELECT id FROM site_pages WHERE key = 'new_patients'");
    expect(a.db.prepare('SELECT page_id, chats FROM site_daily ORDER BY page_id').all()).toEqual([
      { page_id: 0, chats: 1 },
      { page_id: pageId, chats: 1 },
    ]);
    expect(a.db.prepare('SELECT source, conversation_id, page_id, utm_source, utm_medium, utm_campaign, click_id FROM attributions').all()).toEqual([
      { source: 'chat', conversation_id: id, page_id: pageId, utm_source: 'google', utm_medium: null, utm_campaign: 'spring_2026', click_id: CLICK },
    ]);
    expect(count(a, 'SELECT count(*) FROM site_chat_starts WHERE conversation_id = ?', id)).toBe(1);

    // The same post again, with no token (its answer was lost) or with the token: one message, one start, one count.
    const before = a.db.prepare('SELECT (SELECT count(*) FROM conversation_messages), (SELECT count(*) FROM conversation_events), (SELECT count(*) FROM attributions), (SELECT sum(chats) FROM site_daily)').raw().get();
    for (const retry of [body, { ...body, token }]) {
      const res = await post(a, retry);
      expect(res.statusCode).toBe(200);
      expect(addressOf(tokenOf(res))).toBe(addressOf(token));
      expect(res.json<{ messages: ChatMessageView[] }>().messages.map((m) => m.text)).toEqual(['Do you take new patients?']);
    }
    expect(a.db.prepare('SELECT (SELECT count(*) FROM conversation_messages), (SELECT count(*) FROM conversation_events), (SELECT count(*) FROM attributions), (SELECT sum(chats) FROM site_daily)').raw().get()).toEqual(before);

    // A second message on the token is the same conversation, and starts nothing new.
    const second = await post(a, { token, text: 'And on Saturdays?', page: 'contact' });
    expect(second.json<{ messages: ChatMessageView[] }>().messages.map((m) => m.text)).toEqual(['Do you take new patients?', 'And on Saturdays?']);
    expect(count(a, "SELECT count(*) FROM conversations WHERE channel = 'webchat'")).toBe(1);
    expect(count(a, "SELECT count(*) FROM conversation_events WHERE type = 'chat_started'")).toBe(1);

    // A different visitor's first message is a conversation of its own, on another address.
    const other = await post(a, { page: 'embed' }, { ip: '198.51.100.4' });
    expect(addressOf(tokenOf(other))).not.toBe(addressOf(token));
    expect(count(a, "SELECT count(*) FROM conversations WHERE channel = 'webchat'")).toBe(2);
    expect(count(a, 'SELECT chats FROM site_daily WHERE page_id = 0')).toBe(2);
  });

  it('the poll shows messages only, labels staff as team, and hides blocked, notes and drafts', async () => {
    const a = await app();
    const staff = seedAgent(a.db, { first_name: 'Mabry', last_name: 'Tolland', email: 'mabry.tolland@example.com' });
    const token = tokenOf(await post(a, { text: 'Hi there' }));
    const id = count(a, 'SELECT id FROM conversations WHERE address = ?', addressOf(token));
    expect(id, 'the visitor\'s conversation').toEqual(expect.any(Number));
    const at = new Date(clockMs).toISOString();
    const add = a.db.prepare(
      `INSERT INTO conversation_messages (conversation_id, kind, direction, author_kind, author_id, body, delivery, draft_state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    add.run(id, 'message', 'out', 'assistant', null, 'From the assistant', 'sent', null, at, at);
    add.run(id, 'message', 'out', 'staff', staff.id, 'From the team', 'delivered', null, at, at);
    add.run(id, 'message', 'out', 'system', null, 'From the system', 'pending', null, at, at);
    add.run(id, 'message', 'out', 'assistant', null, 'HIDDEN blocked', 'blocked', null, at, at);
    add.run(id, 'message', 'out', 'staff', staff.id, 'HIDDEN failed', 'failed', null, at, at);
    add.run(id, 'note', 'internal', 'staff', staff.id, 'HIDDEN note', null, null, at, at);
    add.run(id, 'draft', 'internal', 'assistant', null, 'HIDDEN draft', null, 'pending', at, at);
    add.run(id, 'call_turn', 'in', 'patient', null, 'HIDDEN call turn', null, null, at, at);
    a.db.prepare("INSERT INTO conversation_events (conversation_id, at, actor_kind, type, detail) VALUES (?, ?, 'system', 'HIDDEN_event', '{}')").run(id, at);

    const res = await poll(a, token);
    expect([res.statusCode, res.headers['cache-control']]).toEqual([200, 'no-store']);
    const got = res.json<{ messages: ChatMessageView[]; typing: boolean }>();
    expect(got.messages.map((m) => [m.from, m.text])).toEqual([
      ['visitor', 'Hi there'],
      ['assistant', 'From the assistant'],
      ['team', 'From the team'],
      ['team', 'From the system'],
    ]);
    for (const m of got.messages) expect(Object.keys(m).sort()).toEqual(['at', 'from', 'id', 'text']);
    expect(res.body).not.toMatch(/HIDDEN|Mabry|Tolland/);
    // after: only later messages.
    const after = got.messages[1]!.id;
    expect((await poll(a, token, after)).json<{ messages: ChatMessageView[] }>().messages.map((m) => m.text)).toEqual(['From the team', 'From the system']);
    // At most the latest 50.
    for (let i = 0; i < 60; i++) add.run(id, 'message', 'out', 'assistant', null, `Line ${i}`, 'sent', null, at, at);
    const many = (await poll(a, token)).json<{ messages: ChatMessageView[] }>().messages;
    expect([many.length, many[0]?.text, many[49]?.text]).toEqual([50, 'Line 10', 'Line 59']);

    // Another visitor's token never reads this thread, and this token never reads theirs.
    const theirs = tokenOf(await post(a, { text: 'OTHER visitor' }, { ip: '198.51.100.9' }));
    expect((await poll(a, theirs)).json<{ messages: ChatMessageView[] }>().messages.map((m) => m.text)).toEqual(['OTHER visitor']);
    expect((await poll(a, token, 0)).body).not.toContain('OTHER visitor');
    // A token with no conversation yet reads nothing; none at all is 401.
    expect((await poll(a, issueChatToken(a.deps.env).token)).json()).toEqual({ messages: [], typing: false });
    const none = await poll(a, null);
    expect([none.statusCode, none.json(), none.headers['cache-control']]).toEqual([401, { error: 'chat_expired' }, 'no-store']);
  });

  it('typing shows while the latest message is the visitor’s, under a minute old, and the assistant is on', async () => {
    const a = await app();
    const token = tokenOf(await post(a, { text: 'Hello?' }));
    expect((await poll(a, token)).json<{ typing: boolean }>().typing).toBe(true);
    clockMs += 61_000;
    expect((await poll(a, token)).json<{ typing: boolean }>().typing).toBe(false);
    await post(a, { token, text: 'Still there?' });
    expect((await poll(a, token)).json<{ typing: boolean }>().typing).toBe(true);
    a.db.prepare("UPDATE conversations SET assistant = 'off' WHERE address = ?").run(addressOf(token));
    expect((await poll(a, token)).json<{ typing: boolean }>().typing).toBe(false);
  });

  it('a forged, altered or 24-hour-old token is refused', async () => {
    const a = await app();
    const env = a.deps.env;
    const { token, address } = issueChatToken(env);
    expect(readChatToken(env, token)).toEqual({ address, issued_ms: clockMs });
    const [v, addr, issued, mac] = token.split('.') as [string, string, string, string];
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
    const other = issueChatToken(testEnv({ SETTINGS_KEY: Buffer.alloc(32, 7).toString('base64') })).token;
    const bad = [
      `${v}.${addr}.${issued}.${flip(mac, 5)}`, // altered mac
      `${v}.${flip(addr, 4)}.${issued}.${mac}`, // another address, the same mac
      `${v}.${addr}.${Number(issued) - 1}.${mac}`, // an earlier time, the same mac
      `v2.${addr}.${issued}.${mac}`,
      `${v}.${addr}.${issued}.${mac}A`,
      `${v}.${addr}.${issued}.${mac.slice(0, 42)}`,
      other, // forged under another key
      '',
      'v1...',
      `${token} `,
    ];
    for (const b of bad) expect(readChatToken(env, b), b).toBeNull();
    // 24 hours of real time, to the millisecond; and never issued in the future.
    expect(readChatToken(env, token, clockMs + CHAT_TOKEN_TTL_MS - 1)).not.toBeNull();
    expect(readChatToken(env, token, clockMs + CHAT_TOKEN_TTL_MS)).toBeNull();
    expect(readChatToken(env, issueChatToken(env, { at: clockMs + 1 }).token)).toBeNull();
    const old = issueChatToken(env, { at: clockMs - CHAT_TOKEN_TTL_MS }).token;
    expect(readChatToken(env, old)).toBeNull();

    for (const b of [...bad.filter((x) => x !== '' && !x.endsWith(' ')), old]) {
      const p = await poll(a, b);
      expect([p.statusCode, p.json()], b).toEqual([401, { error: 'chat_expired' }]);
      const s = await post(a, { token: b });
      expect([s.statusCode, s.json()], b).toEqual([401, { error: 'chat_expired' }]);
    }
    expect(count(a, "SELECT count(*) FROM conversations WHERE channel = 'webchat'")).toBe(0);
  });

  it('two concurrent first posts with one token make one conversation', async () => {
    clockMs = T0;
    setClockForTests(() => clockMs);
    tmp = tmpDb();
    seedSite(tmp.db);
    const env = testEnv();
    for (let round = 0; round < 3; round++) {
      const { token, address } = issueChatToken(env);
      const results = await raceChats(tmp.file, env, clockMs, [
        { token, client_id: randomUUID(), text: 'First?', page: 'home', ip: '203.0.113.7' },
        { token, client_id: randomUUID(), text: 'Second?', page: 'home', ip: '203.0.113.7' },
      ]);
      expect(results).toEqual([
        { ok: true, error: null },
        { ok: true, error: null },
      ]);
      const ids = tmp.db.prepare('SELECT id FROM conversations WHERE address = ?').pluck().all(address) as number[];
      expect(ids).toHaveLength(1);
      expect(tmp.db.prepare("SELECT count(*) FROM conversation_events WHERE conversation_id = ? AND type = 'chat_started'").pluck().get(ids[0])).toBe(1);
      expect(tmp.db.prepare('SELECT count(*) FROM site_chat_starts WHERE conversation_id = ?').pluck().get(ids[0])).toBe(1);
      expect(tmp.db.prepare("SELECT count(*) FROM conversation_messages WHERE conversation_id = ? AND direction = 'in'").pluck().get(ids[0])).toBe(2);
    }
    expect(tmp.db.prepare('SELECT chats FROM site_daily WHERE page_id = 0').pluck().get()).toBe(3);
  });

  it('the per-token and per-IP limits answer 429', async () => {
    const a = await app();
    const token = tokenOf(await post(a, { text: 'One' }));
    // 20 a minute on one token: this is its 2nd to 20th; the 21st is refused and writes nothing.
    for (let i = 2; i <= 20; i++) expect((await post(a, { token, text: `Line ${i}` }, { ip: `198.51.100.${i}` })).statusCode, String(i)).toBe(200);
    const held = await post(a, { token, text: 'Too many' }, { ip: '198.51.100.99' });
    expect([held.statusCode, held.json(), held.headers['cache-control']]).toEqual([429, { error: 'rate_limited' }, 'no-store']);
    expect(count(a, "SELECT count(*) FROM conversation_messages WHERE body = 'Too many'")).toBe(0);
    clockMs += 60_000;
    expect((await post(a, { token, text: 'A minute later' }, { ip: '198.51.100.98' })).statusCode).toBe(200);
    // 200 a day on one token: 21 so far; the day's 179 more are written as if over the last hours.
    const id = count(a, 'SELECT id FROM conversations WHERE address = ?', addressOf(token));
    const at = new Date(clockMs - 3_600_000).toISOString();
    const add = a.db.prepare(
      "INSERT INTO conversation_messages (conversation_id, kind, direction, author_kind, body, created_at, updated_at) VALUES (?, 'message', 'in', 'patient', 'Earlier', ?, ?)",
    );
    for (let i = 0; i < 179; i++) add.run(id, at, at);
    clockMs += 60_000;
    const daily = await post(a, { token, text: 'Over the day' }, { ip: '198.51.100.97' });
    expect([daily.statusCode, daily.json()]).toEqual([429, { error: 'rate_limited' }]);
    // A day later the token itself has expired.
    clockMs += CHAT_TOKEN_TTL_MS;
    expect((await post(a, { token }, { ip: '198.51.100.96' })).statusCode).toBe(401);

    // 60 a minute from one IP, whatever the token: the 61st is refused before anything is read.
    const codes: number[] = [];
    for (let i = 0; i < 61; i++) codes.push((await post(a, { token: 'v1.x.1.y' }, { ip: '192.0.2.50' })).statusCode);
    expect([codes.slice(0, 60).every((c) => c === 401), codes[60]]).toEqual([true, 429]);
    const ipHeld = await post(a, {}, { ip: '192.0.2.50' });
    expect([ipHeld.statusCode, ipHeld.headers['cache-control']]).toEqual([429, 'no-store']);
    expect((await post(a, {}, { ip: '192.0.2.51' })).statusCode).toBe(200);
  });

  it('a 31st new conversation from one IP in a practice day is refused with the busy line, and so is the 501st for the practice', async () => {
    const a = await app();
    const rows = () => count(a, 'SELECT (SELECT count(*) FROM conversations) + (SELECT count(*) FROM site_chat_starts) + (SELECT count(*) FROM conversation_messages)');
    for (let i = 0; i < 30; i++) expect((await post(a, { text: `Visitor ${i}` }, { ip: '203.0.113.40' })).statusCode, String(i)).toBe(200);
    let before = rows();
    const busy = await post(a, { text: 'One more' }, { ip: '203.0.113.40' });
    expect([busy.statusCode, busy.json(), busy.headers['cache-control']]).toEqual([429, { error: 'chat_busy', message: BUSY }, 'no-store']);
    expect(rows()).toBe(before);
    // Another IP is not held back by this one's.
    const elsewhere = await post(a, { text: 'Elsewhere' }, { ip: '203.0.113.41' });
    expect(elsewhere.statusCode).toBe(200);

    // 500 for the practice: 31 so far; 469 more conversations started today from other visitors.
    const at = new Date(clockMs).toISOString();
    const day = a.db.prepare('SELECT day FROM site_chat_starts LIMIT 1').pluck().get() as string;
    const conv = a.db.prepare("INSERT INTO conversations (kind, channel, address, last_activity_at, created_at, updated_at) VALUES ('patient', 'webchat', ?, ?, ?, ?)");
    const start = a.db.prepare("INSERT INTO site_chat_starts (conversation_id, day, ip_mark) VALUES (?, ?, x'00')");
    a.db.transaction(() => {
      for (let i = 0; i < 469; i++) start.run(Number(conv.run(`wc_${String(i).padStart(22, '0')}`, at, at, at).lastInsertRowid), day);
    })();
    expect(count(a, 'SELECT count(*) FROM site_chat_starts WHERE day = ?', day)).toBe(500);
    before = rows();
    const full = await post(a, { text: 'Hello' }, { ip: '203.0.113.42' });
    expect([full.statusCode, full.json()]).toEqual([429, { error: 'chat_busy', message: BUSY }]);
    expect(rows()).toBe(before);
    // A visitor already chatting is not new: their thread goes on.
    expect((await post(a, { token: tokenOf(elsewhere), text: 'Still here' }, { ip: '203.0.113.41' })).statusCode).toBe(200);

    // The next practice day starts again.
    clockMs += 24 * 3_600_000;
    expect((await post(a, { text: 'Tomorrow' }, { ip: '203.0.113.42' })).statusCode).toBe(200);
    expect((await post(a, { text: 'Tomorrow too' }, { ip: '203.0.113.40' })).statusCode).toBe(200);
  });

  it('the assistant answers through the gate, and the first webchat reply does not repeat the greeting', async () => {
    const a = await app();
    const token = tokenOf(await post(a, { text: 'Do you see children?' }));
    await inboundIdle();
    // The inbound chain handed the turn to the trigger; run it with a scripted model.
    expect(a.deps.assistantTrigger.heard.map((h) => h.conversation.address)).toEqual([addressOf(token)]);
    scriptedAssistant(a, 'Yes, we see children of every age.');
    const engine = createAssistantEngine(a.deps);
    const id = count(a, 'SELECT id FROM conversations WHERE address = ?', addressOf(token));
    const turn = await engine.runTurn(id, { signal: new AbortController().signal });
    expect(turn.outcome).toBe('replied');
    expect(a.db.prepare("SELECT author_kind, outcome FROM send_log WHERE conversation_id = ? AND channel = 'webchat'").all(id)).toEqual([{ author_kind: 'assistant', outcome: 'sent' }]);
    const thread = (await poll(a, token)).json<{ messages: ChatMessageView[]; typing: boolean }>();
    expect(thread.messages.map((m) => [m.from, m.text])).toEqual([
      ['visitor', 'Do you see children?'],
      ['assistant', 'Yes, we see children of every age.'],
    ]);
    expect(thread.typing).toBe(false);
    for (const line of [DEFAULT_ASSISTANT_SETTINGS.greetings.chat, DEFAULT_ASSISTANT_SETTINGS.greetings.after_hours]) {
      expect(thread.messages[1]?.text).not.toContain(line);
    }
  });

  it('the chat config gives the greeting, the after-hours line only when closed, and the phone', async () => {
    const a = await app();
    const config = () => a.app.inject({ method: 'GET', url: '/api/public/chat/config?page=home', headers: { host: SITE } });
    const open = await config();
    expect([open.statusCode, open.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(open.json()).toEqual({
      greeting: DEFAULT_ASSISTANT_SETTINGS.greetings.chat,
      after_hours: null,
      practice: expect.any(String),
      phone: '(602) 555-0100',
      trigger: null,
      fictional: true,
    });
    clockMs = Date.parse('2026-11-10T20:00:00-07:00');
    expect((await config()).json<{ after_hours: string | null }>().after_hours).toBe(DEFAULT_ASSISTANT_SETTINGS.greetings.after_hours);
    const badPage = await a.app.inject({ method: 'GET', url: '/api/public/chat/config?page=%3Cx%3E', headers: { host: SITE } });
    expect(badPage.statusCode).toBe(400);
  });

  it('a post is small JSON from the site: 8 KB, text 1–1000, a uuid client id, a page key', async () => {
    const a = await app();
    for (const [body, status] of [
      [{ text: 'x'.repeat(1000) }, 200],
      [{ text: 'x'.repeat(1001) }, 400],
      [{ text: '   ' }, 400],
      [{ text: '' }, 400],
      [{ client_id: 'not-a-uuid' }, 400],
      [{ page: '../admin' }, 400],
      [{ page: 'no_such_page' }, 404],
      [{ token: 'x'.repeat(300) }, 400],
    ] as const) {
      const res = await post(a, body as Post);
      expect([JSON.stringify(body).slice(0, 40), res.statusCode]).toEqual([JSON.stringify(body).slice(0, 40), status]);
    }
    const big = await a.app.inject({
      method: 'POST',
      url: '/api/public/chat/messages',
      headers: { host: SITE, 'content-type': 'application/json' },
      payload: JSON.stringify({ client_id: randomUUID(), text: 'x', page: 'home', utm: { pad: 'x'.repeat(9000) } }),
    });
    expect(big.statusCode).toBe(413);
    // From the app's origin: refused before anything is read.
    const cross = await post(a, {}, { origin: 'https://prima.example.test' });
    expect([cross.statusCode, cross.json()]).toEqual([403, { error: 'bad_origin' }]);
    expect(count(a, "SELECT count(*) FROM conversations WHERE channel = 'webchat'")).toBe(1);
  });

  it('logs from a chat, a poll and a beacon hold no text, token, IP or user agent', async () => {
    const cap = captureLogger();
    const a = await app({ log: cap });
    const ua = 'Mozilla/5.0 (UniqueAgentMarker)';
    const res = await a.app.inject({
      method: 'POST',
      url: '/api/public/chat/messages',
      headers: { host: SITE, origin: ORIGIN, 'user-agent': ua },
      remoteAddress: '203.0.113.77',
      payload: { client_id: randomUUID(), text: 'My secret question about Zyloquent', page: 'home', utm: { utm_source: 'srcmarker', click_id: CLICK } },
    });
    const token = tokenOf(res);
    scriptedAssistant(a, 'Answer about Quorbellin.');
    const id = count(a, 'SELECT id FROM conversations WHERE address = ?', addressOf(token));
    expect(id, 'the visitor\'s conversation').toEqual(expect.any(Number));
    expect((await createAssistantEngine(a.deps).runTurn(id, { signal: new AbortController().signal })).outcome).toBe('replied');
    await a.app.inject({ method: 'GET', url: '/api/public/chat/messages?after=0', headers: { host: SITE, 'x-chat-token': token, 'user-agent': ua }, remoteAddress: '203.0.113.77' });
    for (const page of ['home', 'team']) {
      await a.app.inject({ method: 'POST', url: '/api/public/site/view', headers: { host: SITE, origin: ORIGIN, 'user-agent': ua }, remoteAddress: '203.0.113.77', payload: { page } });
    }
    const text = cap.text();
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain('site_chat');
    for (const secret of ['Zyloquent', 'secret question', 'Quorbellin', token, addressOf(token), token.split('.')[3] ?? 'x', '203.0.113.77', 'UniqueAgentMarker', 'srcmarker', CLICK]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('a token lives 24 hours of real time, counted here in literal milliseconds', async () => {
    const a = await app();
    const env = a.deps.env;
    const DAY_MS = 24 * 60 * 60 * 1000;
    const fresh = issueChatToken(env, { at: clockMs - DAY_MS + 60_000 });
    expect(readChatToken(env, fresh.token)).toEqual({ address: fresh.address, issued_ms: clockMs - DAY_MS + 60_000 });
    for (const at of [clockMs - DAY_MS, clockMs - DAY_MS - 1_000]) {
      const old = issueChatToken(env, { address: fresh.address, at }).token;
      expect(readChatToken(env, old), String(clockMs - at)).toBeNull();
      const p = await poll(a, old);
      expect([p.statusCode, p.json()]).toEqual([401, { error: 'chat_expired' }]);
      const s = await post(a, { token: old });
      expect([s.statusCode, s.json()]).toEqual([401, { error: 'chat_expired' }]);
    }
  });

  it('a poll after an id reads only its own thread, whatever another visitor wrote since', async () => {
    const a = await app();
    const mine = tokenOf(await post(a, { text: 'MINE first' }, { ip: '203.0.113.21' }));
    const seen = (await poll(a, mine)).json<{ messages: ChatMessageView[] }>().messages;
    expect(seen.map((m) => m.text)).toEqual(['MINE first']);
    const theirs = tokenOf(await post(a, { text: 'THEIRS first' }, { ip: '203.0.113.22' }));
    expect((await post(a, { token: theirs, text: 'THEIRS second' }, { ip: '203.0.113.22' })).statusCode).toBe(200);
    expect((await post(a, { token: mine, text: 'MINE second' }, { ip: '203.0.113.21' })).statusCode).toBe(200);
    const after = seen[0]!.id;
    const read = async (token: string) => (await poll(a, token, after)).json<{ messages: ChatMessageView[] }>().messages.map((m) => m.text);
    expect(await read(mine)).toEqual(['MINE second']);
    expect(await read(theirs)).toEqual(['THEIRS first', 'THEIRS second']);
  });

  it('a post without a token gets its conversation back only within 24 hours of the post it retries, counted here in literal milliseconds', async () => {
    const a = await app();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const first = { client_id: randomUUID(), text: 'Is parking free?' };
    const token = tokenOf(await post(a, first));
    await inboundIdle();
    const rows = () =>
      a.db
        .prepare(
          'SELECT (SELECT count(*) FROM conversations), (SELECT count(*) FROM conversation_messages), (SELECT count(*) FROM conversation_events), (SELECT count(*) FROM site_chat_starts), (SELECT sum(chats) FROM site_daily)',
        )
        .raw()
        .get();
    const before = rows();
    // A millisecond before the 24 hours end, the lost answer is given again: the same address, the same thread.
    clockMs = T0 + DAY_MS - 1;
    const late = await post(a, first);
    expect([late.statusCode, addressOf(tokenOf(late)), late.json<{ messages: ChatMessageView[] }>().messages.map((m) => m.text)]).toEqual([
      200,
      addressOf(token),
      ['Is parking free?'],
    ]);
    // From the 24th hour on, the client id is no credential: refused like an expired token, with no token or thread.
    for (const ms of [T0 + DAY_MS, T0 + 30 * DAY_MS]) {
      clockMs = ms;
      const res = await post(a, first);
      expect([res.statusCode, res.json()], String(ms - T0)).toEqual([401, { error: 'chat_expired' }]);
    }
    expect(rows()).toEqual(before);
  });
});

async function raceChats(file: string, env: ReturnType<typeof testEnv>, clock: number, posts: object[]): Promise<{ ok: boolean; error: string | null }[]> {
  const start = new Int32Array(new SharedArrayBuffer(4));
  const workers = posts.map(
    (p) =>
      new Worker(new URL('./race.worker.mjs', import.meta.url), {
        execArgv: ['--experimental-transform-types', '--no-warnings'],
        workerData: { mode: 'chat', file, clock, start: start.buffer, env, post: p },
      }),
  );
  const outcomes = workers.map(
    (w) =>
      new Promise<{ ok: boolean; error: string | null }>((resolve, reject) => {
        w.on('error', reject);
        w.on('message', (m: unknown) => {
          if (m !== 'ready') resolve(m as { ok: boolean; error: string | null });
        });
      }),
  );
  await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
  Atomics.store(start, 0, 1);
  Atomics.notify(start, 0);
  return Promise.all(outcomes);
}
