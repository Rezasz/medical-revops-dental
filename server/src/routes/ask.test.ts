import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, captureLogger, fakeChatModel, type FakeChatModel } from '../../test/helpers.js';
import { buildApp } from '../app.js';
import { at, buildWorld, closeWorld, TUE, type World } from '../ask/fake-world.js';
import type { AskAnswer, SearchGroup, SessionUser } from '../contracts.js';
import { ASK_LIMIT } from '../contracts.js';
import type { ProposalView } from '../contracts.js';
import { propose } from '../ask/proposals/decide.js';
import { outreachPaused, setOutreachPaused } from '../gate/gate.js';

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

  it('approve and decline routes: access, codes, and no args or names in the logs', async () => {
    const r = await rig();
    const { world } = r;
    setOutreachPaused(world.db, false);
    const BODY = 'Thursday at nine works, see you then.';
    const made = await propose(world.deps, world.staff, 'message', { conversation_id: world.maribel.id, body: BODY }, { cited: new Set([String(world.maribel.id)]) }, new AbortController().signal);
    if (!made.ok) throw new Error(made.code);
    const p = made.proposal as ProposalView & { token: string };
    const staff = r.cookie(world.staff);
    const admin = r.cookie(world.admin);
    const owner = r.cookie(world.owner);
    const send = (cookie: string | null, method: 'GET' | 'POST', url: string, payload?: object) =>
      r.app().inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload ? { payload } : {}) });
    const approve = (cookie: string | null, id: number | string, payload: object) => send(cookie, 'POST', `/api/ask/proposals/${id}/approve`, payload);
    const decline = (cookie: string | null, id: number | string) => send(cookie, 'POST', `/api/ask/proposals/${id}/decline`);
    const code = (res: LightMyRequestResponse): unknown => (res.json() as { error?: unknown }).error;

    // Signed out: 401 on all three.
    expect((await approve(null, p.id, { token: p.token })).statusCode).toBe(401);
    expect((await decline(null, p.id)).statusCode).toBe(401);
    expect((await send(null, 'GET', '/api/ask/proposals')).statusCode).toBe(401);
    // Someone else's: 403 not_yours, the same for an admin and the owner.
    for (const cookie of [admin, owner]) {
      const a = await approve(cookie, p.id, { token: p.token });
      expect([a.statusCode, code(a)]).toEqual([403, 'not_yours']);
      const d = await decline(cookie, p.id);
      expect([d.statusCode, code(d)]).toEqual([403, 'not_yours']);
    }
    // The body is the token and nothing else: args, a kind or a different conversation are a 400, and nothing runs.
    for (const body of [{ token: p.token, args: { conversation_id: 1, body: 'Other text' } }, { token: p.token, kind: 'pause_outreach' }, {}, { token: 7 }]) {
      const res = await approve(staff, p.id, body);
      expect([res.statusCode, code(res)], JSON.stringify(Object.keys(body))).toEqual([400, 'invalid_request']);
    }
    expect([(await approve(staff, 'abc', { token: p.token })).statusCode, (await approve(staff, 999_999, { token: p.token })).statusCode]).toEqual([400, 404]);
    const forged = await approve(staff, p.id, { token: `${p.token.slice(0, -1)}${p.token.endsWith('A') ? 'B' : 'A'}` });
    expect([forged.statusCode, code(forged)]).toEqual([409, 'invalid_token']);
    // The list: the maker's own, newest first, never a token; an admin's is everyone's.
    const mine = await send(staff, 'GET', '/api/ask/proposals');
    expect(mine.statusCode).toBe(200);
    expect((mine.json() as { proposals: ProposalView[]; next: string | null }).proposals).toEqual([expect.objectContaining({ id: p.id, state: 'pending', token: null })]);
    expect((await send(owner, 'GET', '/api/ask/proposals')).json()).toMatchObject({ proposals: [{ id: p.id }], next: null });
    expect((await send(staff, 'GET', '/api/ask/proposals?before=abc')).statusCode).toBe(400);
    // The maker approves once: it runs (the fake world has no channel, so the gate fails it) and a second tap is used.
    const ran = await approve(staff, p.id, { token: p.token });
    expect(ran.statusCode).toBe(200);
    expect((ran.json() as { proposal: ProposalView }).proposal).toMatchObject({ id: p.id, token: null });
    expect(['done', 'failed']).toContain((ran.json() as { proposal: ProposalView }).proposal.state);
    const again = await approve(staff, p.id, { token: p.token });
    expect([again.statusCode, code(again)]).toEqual([409, 'used']);
    // An admin's pause, approved by its maker, pauses; a decline by its maker declines.
    const pause = await propose(world.deps, world.admin, 'pause_outreach', {}, { cited: new Set() }, new AbortController().signal);
    const other = await propose(world.deps, world.admin, 'pause_outreach', {}, { cited: new Set() }, new AbortController().signal);
    if (!pause.ok || !other.ok) throw new Error('not proposed');
    const paused = await approve(admin, pause.proposal.id, { token: pause.proposal.token });
    expect([paused.statusCode, (paused.json() as { proposal: ProposalView }).proposal.state]).toEqual([200, 'done']);
    expect(outreachPaused(world.db)).toBe(true);
    const declined = await decline(admin, other.proposal.id);
    expect([declined.statusCode, (declined.json() as { proposal: ProposalView }).proposal.state]).toEqual([200, 'declined']);
    expect([(await decline(admin, other.proposal.id)).statusCode]).toEqual([409]);
    // No name, no text, no args and no token in a log line or an error body.
    const text = r.log.text();
    for (const secret of ['Maribel', 'Quenby', BODY, 'Other text', p.token, pause.proposal.token as string, '"args"', 'Pell', 'Ruddock', 'Oriel', 'Quast']) expect(text, secret).not.toContain(secret);
  });
});
