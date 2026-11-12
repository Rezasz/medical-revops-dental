import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, captureLogger, fakeChatModel, type FakeChatModel } from '../../test/helpers.js';
import { buildApp } from '../app.js';
import { at, buildWorld, closeWorld, TUE, type World } from '../ask/fake-world.js';
import type { AskAnswer, SearchGroup, SessionUser } from '../contracts.js';
import { ASK_LIMIT } from '../contracts.js';

let w: World | undefined;
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  await closeWorld(w);
  w = undefined;
});

interface Rig {
  world: World;
  model: FakeChatModel;
  log: ReturnType<typeof captureLogger>;
  app: () => FastifyInstance;
  cookie: (user: SessionUser) => string;
  post: (cookie: string | null, body: unknown) => Promise<LightMyRequestResponse>;
  search: (cookie: string | null, q: string) => Promise<LightMyRequestResponse>;
}

/** The real app over the ask world, with a capturing log and a model that phrases one fixed sentence. */
async function rig(o: { noKey?: boolean } = {}): Promise<Rig> {
  at(TUE, '10:00');
  const log = captureLogger();
  const model = fakeChatModel(() => ({ content: 'Two are waiting, first [[c:' + w!.maribel.id + ']].', tool_calls: [] }));
  w = buildWorld({ deps: { chatModel: model, log: log.log }, ...(o.noKey ? { noKey: true } : {}) });
  app = await buildApp(w.deps);
  await app.ready();
  const a = app;
  const world = w;
  return {
    world,
    model,
    log,
    app: () => a,
    cookie: (user) => authCookie(a, world.db, user),
    post: (cookie, body) => a.inject({ method: 'POST', url: '/api/ask', ...(cookie ? { headers: { cookie } } : {}), payload: body as object }),
    search: (cookie, q) => a.inject({ method: 'GET', url: `/api/ask/search?q=${encodeURIComponent(q)}`, ...(cookie ? { headers: { cookie } } : {}) }),
  };
}

describe('the ask routes', () => {
  it('any signed-in user; signed out 401; 31 asks in 10 minutes → 429', async () => {
    const r = await rig();
    for (const [route, send] of [['search', () => r.search(null, 'maribel')], ['ask', () => r.post(null, { question: 'Who is waiting?' })]] as const) {
      const res = await send();
      expect(res.statusCode, route).toBe(401);
    }
    // Owner, staff admin and staff member are all let in, on both routes.
    for (const user of [r.world.owner, r.world.admin, r.world.staff]) {
      const cookie = r.cookie(user);
      const found = await r.search(cookie, 'maribel');
      expect(found.statusCode, user.kind).toBe(200);
      expect((found.json() as { groups: SearchGroup[] }).groups.map((g) => g.kind)).toEqual(['patient', 'conversation']);
      const asked = await r.post(cookie, { question: 'Who is waiting?' });
      expect(asked.statusCode, user.kind).toBe(200);
      const answer = (asked.json() as { answer: AskAnswer }).answer;
      expect(answer).toMatchObject({ model: 'used', guarded: false, tools: ['Read who is waiting'] });
      expect(answer.segments.some((s) => 'cite' in s)).toBe(true);
    }

    // The staff member has made one ask; 29 more fit in the window and the 31st is refused, with nothing run for it.
    const cookie = r.cookie(r.world.staff);
    const before = r.model.requests.length;
    for (let i = 0; i < ASK_LIMIT.asks - 1; i++) expect((await r.post(cookie, { question: 'Who is waiting?' })).statusCode, `ask ${i + 2}`).toBe(200);
    expect(r.model.requests.length - before).toBe(ASK_LIMIT.asks - 1);
    const refused = await r.post(cookie, { question: 'Who is waiting?' });
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: 'rate_limited' });
    expect(r.model.requests.length - before).toBe(ASK_LIMIT.asks - 1);
    // Search is not limited, and the limit is the person's: the admin and the owner still ask.
    expect((await r.search(cookie, 'maribel')).statusCode).toBe(200);
    expect((await r.post(r.cookie(r.world.admin), { question: 'Who is waiting?' })).statusCode).toBe(200);
    expect((await r.post(r.cookie(r.world.owner), { question: 'Who is waiting?' })).statusCode).toBe(200);
    // The window slides on real time: still full at 10:09, and open again once ten minutes have passed.
    at(TUE, '10:09');
    expect((await r.post(cookie, { question: 'Who is waiting?' })).statusCode).toBe(429);
    at(TUE, '10:10');
    expect((await r.post(cookie, { question: 'Who is waiting?' })).statusCode).toBe(200);
  });

  it('a body that is not a question is a 400 and counts for nothing; search needs 1 to 100 characters', async () => {
    const r = await rig();
    const cookie = r.cookie(r.world.staff);
    const turn = { role: 'user', text: 'hi' };
    for (const body of [
      {},
      { question: '' },
      { question: '   ' },
      { question: 'x'.repeat(501) },
      { question: 'ok', history: Array.from({ length: 7 }, () => turn) },
      { question: 'ok', history: [{ role: 'user', text: 'x'.repeat(2001) }] },
      { question: 'ok', history: [{ role: 'system', text: 'hi' }] },
      { question: 'ok', extra: 1 },
    ]) {
      const res = await r.post(cookie, body);
      expect(res.statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect((res.json() as { error: string }).error).toBe('invalid_request');
    }
    // Six turns and 500 characters fit.
    expect((await r.post(cookie, { question: 'x'.repeat(500), history: Array.from({ length: 6 }, () => turn) })).statusCode).toBe(200);
    // None of the refusals used up the person's window: 29 more asks fit after the one above.
    for (let i = 0; i < ASK_LIMIT.asks - 1; i++) expect((await r.post(cookie, { question: 'Who is waiting?' })).statusCode).toBe(200);
    expect((await r.post(cookie, { question: 'Who is waiting?' })).statusCode).toBe(429);

    expect((await r.search(cookie, '')).statusCode).toBe(400);
    expect((await r.search(cookie, 'x'.repeat(101))).statusCode).toBe(400);
    expect((await r.search(cookie, 'x'.repeat(100))).statusCode).toBe(200);
    expect((await r.app().inject({ method: 'GET', url: '/api/ask/search', headers: { cookie } })).statusCode).toBe(400);
  });

  it("the owner's search is audited as the owner's inbox list is; a staff member's is not", async () => {
    const r = await rig();
    await r.search(r.cookie(r.world.staff), 'maribel');
    expect(r.world.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'conversation.list'").pluck().get()).toBe(0);
    await r.search(r.cookie(r.world.owner), 'maribel');
    expect(r.world.db.prepare("SELECT COUNT(*) FROM audit_log WHERE action = 'conversation.list'").pluck().get()).toBe(1);
  });

  it('no question, answer or name reaches the logs', async () => {
    const r = await rig();
    const cookie = r.cookie(r.world.staff);
    const question = 'Tell me about Maribel Quenby and her zirconium crown';
    const asked = await r.post(cookie, { question, history: [{ role: 'user', text: 'Odile Brack called yesterday' }] });
    expect(asked.statusCode).toBe(200);
    await r.search(cookie, 'maribel quenby');
    await r.post(cookie, { question: 'Who is waiting?' });
    await r.post(cookie, { question: 'Find Maribel' });
    await r.post(cookie, { question: '' });
    const text = r.log.text();
    // Something was logged (the lines are there), and none carries what was asked, answered or named.
    const lines = r.log.lines();
    expect(lines.filter((l) => l.msg === 'ask').length).toBe(3);
    for (const secret of ['Maribel', 'Quenby', 'zirconium', 'Odile', 'Brack', 'Tell me about', 'Two are waiting', 'maribel', '5550141', 'quenby', 'Find Maribel']) {
      expect(text, secret).not.toContain(secret);
    }
    // The ask lines carry names of tools and counts only.
    for (const line of lines.filter((l) => l.msg === 'ask')) {
      expect(Object.keys(line).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg', 'req', 'res', 'reqId', 'responseTime'].includes(k)).sort()).toEqual(['cards', 'ms', 'outcome', 'rounds', 'tool_calls', 'tools']);
    }
  });
});
