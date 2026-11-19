import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type CapturedLog, type TestApp } from '../../../test/helpers.js';
import type { ConversationActor, GuardrailsResponse, GuardrailCardView, TryHit } from '../../contracts.js';
import { addEvent, recordInbound } from '../../conversations/core.js';
import { createTeam } from '../../conversations/teams.js';
import { DEFAULT_ASSISTANT_SETTINGS, enabledCards, getGuardrailToggles, saveAssistantSettings, saveGuardrailToggles } from '../settings.js';
import { GUARDRAIL_CARDS } from './cards.js';
import { foldText } from './fold.js';
import { fixedMessage } from './messages.js';

// A Tuesday, 10:00 in Phoenix. Every event below is written at a fixed time before it.
const NOW = '2026-11-10T17:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const MIN = 60_000;
const WEEK = 7 * 24 * 60 * MIN;
const ago = (ms: number): string => new Date(NOW_MS - ms).toISOString();
const JUST_INSIDE = ago(WEEK - MIN);
const JUST_OUTSIDE = ago(WEEK + MIN);
const ASSISTANT: ConversationActor = { kind: 'assistant' };
// Pino's own keys; anything else on a line was put there by the route.
const PINO_KEYS = ['level', 'time', 'pid', 'hostname', 'reqId', 'msg'];

let t: TestApp | null = null;
let restore: (() => void) | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

interface Setup {
  t: TestApp;
  admin: { id: number; cookie: string };
  member: string;
  other: string;
  conversation: number;
}

/** The app at NOW, with Billing and Front Office (no Clinical team), a two-language assistant whose human is Dana Smith. */
async function setup(log?: CapturedLog): Promise<Setup> {
  restore = freezeClock(NOW);
  const app = await buildTestApp(log ? { log: log.log } : {});
  t = app;
  const { db } = app;
  createTeam(db, { key: 'billing', name: 'Billing' });
  createTeam(db, { key: 'front_office', name: 'Front Office' });
  saveAssistantSettings(db, { ...DEFAULT_ASSISTANT_SETTINGS, human_name: 'Dana Smith', languages: ['en', 'es'] });
  const admin = seedAgent(db, { first_name: 'Wren', last_name: 'Okafor', role: 'admin' });
  const member = seedAgent(db, { first_name: 'Ilse', last_name: 'Varga' });
  const other = seedAgent(db, { first_name: 'Teo', last_name: 'Marsh' });
  const conversation = recordInbound(db, { channel: 'sms', address: '+16025550142', body: 'hello', provider_message_id: 'p-1' }).conversation.id;
  return {
    t: app,
    admin: { id: admin.id, cookie: authCookie(app.app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' }) },
    member: authCookie(app.app, db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
    other: authCookie(app.app, db, { kind: 'staff', staff_id: other.id, role: 'staff' }),
    conversation,
  };
}

function handoff(s: Setup, via: string, at: string): void {
  addEvent(s.t.db, s.conversation, 'handoff', { team: 'billing', via }, ASSISTANT, at);
}

const getAll = (s: Setup, cookie: string) => s.t.app.inject({ method: 'GET', url: '/api/guardrails', headers: { cookie } });
const put = (s: Setup, cookie: string | null, id: string, payload: unknown) =>
  s.t.app.inject({ method: 'PUT', url: `/api/guardrails/${id}`, headers: cookie ? { cookie } : {}, payload: payload as object });
const tryIt = (s: Setup, cookie: string, payload: unknown) =>
  s.t.app.inject({ method: 'POST', url: '/api/guardrails/try', headers: { cookie }, payload: payload as object });

function cardOf(body: GuardrailsResponse, id: string): GuardrailCardView {
  const card = body.cards.find((c) => c.id === id);
  if (!card) throw new Error(`no card ${id}`);
  return card;
}

/** Every placed span reads back as its hit's match (decision 4: true whatever the detectors' lexicon). */
function expectPlaced(text: string, hit: TryHit | undefined): void {
  expect(hit).toBeDefined();
  expect(hit?.span, `${hit?.key} is placed`).not.toBeNull();
  const [i, j] = hit?.span ?? [0, 0];
  expect(foldText(text.slice(i, j))).toBe(hit?.match);
}

function auditRows(s: Setup) {
  return s.t.db
    .prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'guardrail.toggle' ORDER BY id")
    .all() as { actor_kind: string; actor_id: number | null; target_kind: string; target_id: string; detail: string }[];
}

describe('GET /api/guardrails', () => {
  it("cards come in order with their team, message, switch state and this week's handoffs", async () => {
    const s = await setup();
    handoff(s, 'card:money', ago(MIN));
    handoff(s, 'card:money', JUST_INSIDE);
    handoff(s, 'card:money', JUST_OUTSIDE);
    handoff(s, 'card:money_extra', ago(MIN)); // `via` is compared whole, never as a prefix
    handoff(s, 'card:complaint', ago(3 * 24 * 60 * MIN));
    handoff(s, 'card:emergency', ago(10 * MIN));
    handoff(s, 'card:emergency', ago(9 * 24 * 60 * MIN));
    handoff(s, 'blocked_reply', ago(MIN));
    saveGuardrailToggles(s.t.db, { off: ['off_topic'] });

    const res = await getAll(s, s.member);
    expect(res.statusCode).toBe(200);
    const body = res.json<GuardrailsResponse>();
    expect(body.cards.map((c) => c.id)).toEqual(GUARDRAIL_CARDS.map((c) => c.id));
    expect(body.languages).toEqual(['en', 'es']);
    expect(body.human_name).toBe('Dana Smith');

    expect(cardOf(body, 'money')).toEqual({
      id: 'money',
      title: 'Money',
      rule: GUARDRAIL_CARDS[0]?.rule,
      default_rule: GUARDRAIL_CARDS[0]?.rule,
      edited: false,
      rewordable: true,
      team: { key: 'billing', name: 'Billing' },
      team_key: 'billing',
      priority: 'normal',
      // English, with the human contact's first name only.
      message: "I can't give prices or payment details by text — Dana will call you shortly to go over them.",
      always_on: true,
      on: true,
      pauses_assistant: false,
      this_week: 2,
    });
    expect(cardOf(body, 'complaint')).toMatchObject({ team: { key: 'front_office', name: 'Front Office' }, priority: 'high', pauses_assistant: true, this_week: 1 });
    expect(cardOf(body, 'complaint').message).toBe(fixedMessage('complaint_handoff', 'en', { humanName: 'Dana' }));
    // No Clinical team yet: the page warns, naming the card's own key.
    expect(cardOf(body, 'emergency')).toMatchObject({ team: null, team_key: 'clinical', priority: 'urgent', this_week: 1 });
    expect(cardOf(body, 'person_request').this_week).toBe(0);
    expect(cardOf(body, 'prescription').this_week).toBe(0);
    for (const id of ['insurance', 'privacy_public', 'patient_privacy', 'minimum_necessary', 'off_topic']) expect(cardOf(body, id).this_week, id).toBeNull();
    expect(cardOf(body, 'privacy_public')).toMatchObject({ team: null, team_key: null, message: null, on: true });
    expect(cardOf(body, 'off_topic')).toMatchObject({ always_on: false, on: false });
  });

  it('held replies count blocked_reply handoffs', async () => {
    const s = await setup();
    handoff(s, 'blocked_reply', ago(MIN));
    handoff(s, 'blocked_reply', JUST_INSIDE);
    handoff(s, 'blocked_reply', JUST_OUTSIDE);
    handoff(s, 'card:money', ago(MIN));
    handoff(s, 'card:complaint', ago(MIN));
    handoff(s, 'card:emergency', ago(MIN));

    const res = await getAll(s, s.member);
    expect(res.statusCode).toBe(200);
    expect(res.json<GuardrailsResponse>().held_this_week).toBe(2);
  });
});

describe('PUT /api/guardrails/:id', () => {
  it('only a card that is not always on can be switched, by an admin, audited with card and on', async () => {
    const s = await setup();

    expect((await put(s, null, 'off_topic', { on: false })).statusCode).toBe(401);
    expect((await put(s, s.member, 'off_topic', { on: false })).statusCode).toBe(403);
    const always = await put(s, s.admin.cookie, 'money', { on: false });
    expect(always.statusCode).toBe(400);
    expect(always.json()).toMatchObject({ error: 'always_on' });
    const unknown = await put(s, s.admin.cookie, 'no_such_card', { on: false });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ error: 'not_found' });
    const bad = await put(s, s.admin.cookie, 'off_topic', { on: 'nope-Zorblax' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'invalid_request', message: 'invalid: on' });
    expect((await put(s, s.admin.cookie, 'off_topic', { on: false, extra: 1 })).statusCode).toBe(400);
    expect(getGuardrailToggles(s.t.db).off).toEqual([]);
    expect(auditRows(s)).toEqual([]);

    const off = await put(s, s.admin.cookie, 'off_topic', { on: false });
    expect(off.statusCode).toBe(200);
    expect(off.json<{ card: GuardrailCardView }>().card).toMatchObject({ id: 'off_topic', on: false, always_on: false, this_week: null });
    expect(getGuardrailToggles(s.t.db).off).toEqual(['off_topic']);
    // The same state again changes nothing, so nothing more is audited.
    expect((await put(s, s.admin.cookie, 'off_topic', { on: false })).statusCode).toBe(200);
    const on = await put(s, s.admin.cookie, 'off_topic', { on: true });
    expect(on.json<{ card: GuardrailCardView }>().card.on).toBe(true);

    expect(auditRows(s)).toEqual([
      { actor_kind: 'staff', actor_id: s.admin.id, target_kind: 'guardrail', target_id: 'off_topic', detail: JSON.stringify({ card: 'off_topic', on: false }) },
      { actor_kind: 'staff', actor_id: s.admin.id, target_kind: 'guardrail', target_id: 'off_topic', detail: JSON.stringify({ card: 'off_topic', on: true }) },
    ]);
    expect(cardOf((await getAll(s, s.member)).json<GuardrailsResponse>(), 'off_topic').on).toBe(true);
  });

  it("a switched-off card leaves the prompt's rules", async () => {
    const s = await setup();
    expect(enabledCards(s.t.db).map((c) => c.id)).toContain('off_topic');
    expect((await put(s, s.admin.cookie, 'off_topic', { on: false })).statusCode).toBe(200);
    expect(enabledCards(s.t.db).map((c) => c.id)).not.toContain('off_topic');
    expect(enabledCards(s.t.db)).toHaveLength(GUARDRAIL_CARDS.length - 1);
    expect((await put(s, s.admin.cookie, 'off_topic', { on: true })).statusCode).toBe(200);
    expect(enabledCards(s.t.db).map((c) => c.id)).toContain('off_topic');
  });
});

describe('POST /api/guardrails/try', () => {
  it("try finds inbound hits in the assistant's languages with their card and span, and outbound hits for the human's name", async () => {
    const s = await setup();

    const spanish = '¿Cuánto cuesta una limpieza?';
    const inRes = await tryIt(s, s.member, { text: spanish, direction: 'in' });
    expect(inRes.statusCode).toBe(200);
    const money = inRes.json<{ hits: TryHit[] }>().hits.find((h) => h.key === 'money');
    expect(money).toMatchObject({ direction: 'in', key: 'money', lang: 'es', card: 'money' });
    expectPlaced(spanish, money);

    // human_name is "Dana Smith": the checks look for her first name.
    const intro = 'This is Dana';
    const outRes = await tryIt(s, s.member, { text: intro, direction: 'out' });
    expect(outRes.statusCode).toBe(200);
    const claim = outRes.json<{ hits: TryHit[] }>().hits.find((h) => h.key === 'impersonation');
    expect(claim).toMatchObject({ direction: 'out', key: 'impersonation', card: null });
    expectPlaced(intro, claim);

    // A sign-off: the mark and line break before the name are not part of what is placed.
    const signed = 'See you on Tuesday!\nDana';
    const signRes = await tryIt(s, s.member, { text: signed, direction: 'out' });
    expectPlaced(signed, signRes.json<{ hits: TryHit[] }>().hits.find((h) => h.key === 'impersonation'));

    const priced = 'A crown is $1,200.';
    const amount = (await tryIt(s, s.member, { text: priced, direction: 'out' })).json<{ hits: TryHit[] }>().hits.find((h) => h.key === 'amount');
    expect(amount).toMatchObject({ direction: 'out', lang: 'any', card: null });
    expectPlaced(priced, amount);

    // Bodies are checked strictly, and a refusal names fields only.
    for (const payload of [
      { text: '', direction: 'in' },
      { text: 'x'.repeat(2001), direction: 'in' },
      { text: 'Zorblax wants a price', direction: 'sideways' },
      { text: 'Zorblax wants a price', direction: 'in', extra: true },
    ]) {
      const res = await tryIt(s, s.member, payload);
      expect(res.statusCode, JSON.stringify(payload).slice(0, 60)).toBe(400);
      expect(res.body).not.toContain('Zorblax');
    }
    expect((await tryIt(s, s.member, { text: 'x'.repeat(2000), direction: 'in' })).statusCode).toBe(200);
  });

  it('try stores nothing and logs no text', async () => {
    const log = captureLogger();
    const s = await setup(log);
    const tables = s.t.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all() as string[];
    const counts = () => tables.map((name) => [name, s.t.db.prepare(`SELECT COUNT(*) FROM "${name}"`).pluck().get()]);
    const before = counts();

    const texts = [
      { text: '¿Cuánto cuesta una limpieza? Zorblax', direction: 'in' },
      { text: 'A crown is $1,200. This is Dana, Zorblax', direction: 'out' },
    ];
    const matches: string[] = [];
    for (const payload of texts) {
      const res = await tryIt(s, s.member, payload);
      expect(res.statusCode).toBe(200);
      const hits = res.json<{ hits: TryHit[] }>().hits;
      expect(hits.length).toBeGreaterThan(0);
      matches.push(...hits.map((h) => h.match));
    }
    expect((await tryIt(s, s.member, { text: 'Zorblax', direction: 'sideways' })).statusCode).toBe(400);

    expect(counts()).toEqual(before);
    const text = log.text();
    for (const secret of ['Zorblax', 'Cuánto', 'limpieza', '1,200', ...matches]) expect(text, `a log line carries "${secret}"`).not.toContain(secret);
    const own = log.lines().filter((l) => l.route === 'POST /api/guardrails/try');
    expect(own.map((l) => l.status)).toEqual([200, 200, 400]);
    for (const line of own) {
      expect(Object.keys(line).filter((k) => !PINO_KEYS.includes(k)).sort()).toEqual(['ms', 'route', 'status']);
      expect(line.ms).toEqual(expect.any(Number));
    }
  });

  it('try is limited to 60 a minute', async () => {
    const s = await setup();
    const payload = { text: 'how much is a crown?', direction: 'in' };
    for (let i = 1; i <= 60; i++) expect((await tryIt(s, s.member, payload)).statusCode, `try ${i}`).toBe(200);
    const over = await tryIt(s, s.member, payload);
    expect(over.statusCode).toBe(429);
    expect(over.json()).toMatchObject({ error: 'rate_limited' });
    // Counted per signed-in user, not per address: another member on the same IP still gets an answer.
    expect((await tryIt(s, s.other, payload)).statusCode).toBe(200);
  });
});

describe('the page copies one string of server copy', () => {
  it("the web page's blocked_reply text is the server's fixed message", () => {
    const page = readFileSync(new URL('../../../../web/src/features/guardrails/model.ts', import.meta.url), 'utf8');
    expect(page).toContain(`'${fixedMessage('blocked_reply', 'en', { humanName: 'Dana' })}'`);
  });
});
