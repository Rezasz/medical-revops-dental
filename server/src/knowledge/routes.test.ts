import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, tmpDb, type CapturedLog, type TestApp } from '../../test/helpers.js';
import { detectOutbound } from '../assistant/guardrails/detect.js';
import { getScenario } from '../assistant/scenarios.js';
import { humanFirstName } from '../assistant/settings.js';
import type { KnowledgeDoc, Passage } from '../contracts/knowledge.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { ATLANTIC_STAFF, seedAtlanticStaff } from '../seed/atlantic.js';
import { ATLANTIC_ASSISTANT, ATLANTIC_KNOWLEDGE, seedAtlanticSetup } from '../seed/atlanticSetup.js';
import { setupFingerprint } from '../suites/fingerprint.js';
import { createDoc } from './store.js';

const T0 = Date.parse('2026-11-10T10:00:00-07:00');
const DAY = 86_400_000;
/** Practice time moves by the demo offset; sessions keep real (test) time, so they do not expire. */
const at = (days: number): string => {
  setDemoOffsetMs(days * DAY);
  return new Date(T0 + days * DAY).toISOString();
};
let cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
  setClockForTests(null);
});

interface Rig {
  t: TestApp;
  admin: string;
  staff: string;
  owner: string;
}

async function rig(log?: CapturedLog): Promise<Rig> {
  setClockForTests(() => T0);
  const t = await buildTestApp(log ? { log: log.log } : {});
  cleanups.push(() => t.cleanup());
  const admin = seedAgent(t.db, { role: 'admin', first_name: 'Quill', last_name: 'Ferro', email: 'quill.ferro@example.com' });
  const member = seedAgent(t.db, { role: 'staff', first_name: 'Odile', last_name: 'Marsh', email: 'odile.marsh@example.com' });
  return {
    t,
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
    owner: authCookie(t.app, t.db, { role: 'admin' }),
  };
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const call = (r: Rig, method: Method, url: string, cookie: string | null, payload?: unknown): Promise<LightMyRequestResponse> =>
  r.t.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload === undefined ? {} : { payload: payload as object }) });

const input = (over: Record<string, unknown> = {}) => ({
  title: 'Location and parking',
  source: 'text',
  source_name: null,
  body: '# Parking\n\nVisitor parking is behind the building.',
  enabled: true,
  review_every_days: 180,
  ...over,
});

async function created(r: Rig, over: Record<string, unknown> = {}): Promise<KnowledgeDoc> {
  const res = await call(r, 'POST', '/api/knowledge', r.admin, input(over));
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ doc: KnowledgeDoc }>().doc;
}

const auditRows = (r: Rig) =>
  r.t.db.prepare("SELECT action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'knowledge.%' ORDER BY id").all() as {
    action: string;
    target_kind: string;
    target_id: string;
    detail: string;
  }[];

describe('knowledge routes', () => {
  it('reads and search for everyone; writes for admins, audited without content', async () => {
    const r = await rig();
    // Signed out: nothing. Staff: reads and search, never a write.
    expect((await call(r, 'GET', '/api/knowledge', null)).statusCode).toBe(401);
    expect((await call(r, 'POST', '/api/knowledge/search', null, { q: 'parking' })).statusCode).toBe(401);
    expect((await call(r, 'POST', '/api/knowledge', null, input())).statusCode).toBe(401);
    expect((await call(r, 'POST', '/api/knowledge', r.staff, input())).statusCode).toBe(403);

    const doc = await created(r, { source: 'pdf', source_name: 'parking-map.pdf' });
    expect(doc).toMatchObject({ title: 'Location and parking', source: 'pdf', source_name: 'parking-map.pdf', enabled: true, status: 'synced', chunks: 1, review_every_days: 180 });
    const owners = await created(r, { title: 'Hours', body: 'We open early on weekdays.' });

    const list = await call(r, 'GET', '/api/knowledge', r.staff);
    expect(list.statusCode).toBe(200);
    expect(list.json<{ docs: KnowledgeDoc[] }>().docs.map((d) => d.id)).toEqual([owners.id, doc.id]);
    const one = await call(r, 'GET', `/api/knowledge/${doc.id}`, r.staff);
    expect(one.json()).toEqual({ doc, body: '# Parking\n\nVisitor parking is behind the building.', chunks: [{ seq: 1, heading: 'Parking', chars: 39 }] });

    const search = await call(r, 'POST', '/api/knowledge/search', r.staff, { q: 'Where can I PARK?' });
    expect(search.statusCode).toBe(200);
    expect(search.json<{ passages: Passage[] }>().passages).toEqual([
      {
        doc_id: doc.id,
        title: 'Location and parking',
        heading: 'Parking',
        parts: [
          { text: 'Visitor ', hit: false },
          { text: 'parking', hit: true },
          { text: ' is behind the building.', hit: false },
        ],
      },
    ]);
    expect((await call(r, 'POST', '/api/knowledge/search', r.staff, { q: 'the a' })).json()).toEqual({ passages: [] });

    for (const [method, url, body] of [
      ['PUT', `/api/knowledge/${doc.id}`, input()],
      ['POST', `/api/knowledge/${doc.id}/reviewed`, undefined],
      ['DELETE', `/api/knowledge/${doc.id}`, undefined],
    ] as const) {
      expect((await call(r, method, url, r.staff, body)).statusCode, `${method} ${url}`).toBe(403);
      expect((await call(r, method, url, null, body)).statusCode, `${method} ${url}`).toBe(401);
    }

    // Strict bodies: fields named, never a value.
    const longTitle = await call(r, 'POST', '/api/knowledge', r.admin, input({ title: `Zanzibar ${'x'.repeat(130)}` }));
    expect(longTitle.statusCode).toBe(400);
    expect(longTitle.json()).toEqual({ error: 'invalid_request', message: 'invalid: title' });
    const extra = await call(r, 'POST', '/api/knowledge', r.admin, { ...input(), url: 'https://example.com/zanzibar' });
    expect(extra.statusCode).toBe(400);
    expect(extra.body).not.toContain('zanzibar');
    expect((await call(r, 'POST', '/api/knowledge/search', r.staff, { q: 'x'.repeat(201) })).statusCode).toBe(400);
    expect((await call(r, 'PUT', `/api/knowledge/${doc.id}`, r.admin, input({ review_every_days: 30 }))).json()).toEqual({ error: 'invalid_request', message: 'invalid: review_every_days' });

    // Unknown ids.
    for (const id of ['999', 'abc', '0']) {
      expect((await call(r, 'GET', `/api/knowledge/${id}`, r.staff)).json()).toEqual({ error: 'not_found' });
      expect((await call(r, 'PUT', `/api/knowledge/${id}`, r.admin, input())).statusCode).toBe(404);
      expect((await call(r, 'POST', `/api/knowledge/${id}/reviewed`, r.admin)).statusCode).toBe(404);
      expect((await call(r, 'DELETE', `/api/knowledge/${id}`, r.admin)).statusCode).toBe(404);
    }

    // The admin edits, reviews and deletes; the owner too.
    const day1 = at(1);
    const put = await call(r, 'PUT', `/api/knowledge/${doc.id}`, r.admin, input({ title: 'Visitor parking', source: 'pdf', source_name: 'parking-map.pdf' }));
    expect(put.statusCode).toBe(200);
    expect(put.json<{ doc: KnowledgeDoc }>().doc).toMatchObject({ id: doc.id, title: 'Visitor parking', reviewed_at: day1 });
    // Saving the same thing again, a day later, changes nothing: no audit entry, and neither date moves.
    const stamps = () => r.t.db.prepare('SELECT reviewed_at, updated_at, read_at, status FROM knowledge_docs WHERE id = ?').get(doc.id);
    const before = stamps();
    const day2 = at(2);
    const again = await call(r, 'PUT', `/api/knowledge/${doc.id}`, r.admin, input({ title: 'Visitor parking', source: 'pdf', source_name: 'parking-map.pdf' }));
    expect(again.statusCode).toBe(200);
    expect(again.json<{ doc: KnowledgeDoc }>().doc).toMatchObject({ id: doc.id, reviewed_at: day1 });
    expect(stamps()).toEqual(before);
    expect(before).toMatchObject({ reviewed_at: day1, updated_at: day1 });
    const reviewed = await call(r, 'POST', `/api/knowledge/${doc.id}/reviewed`, r.owner);
    expect(reviewed.json<{ doc: KnowledgeDoc }>().doc.reviewed_at).toBe(day2);

    // The hit markers never reach a stored body.
    const marked = await created(r, { title: 'Marked', body: 'A \u0002fake\u0003 hit.\r\nNext line.' });
    expect((await call(r, 'GET', `/api/knowledge/${marked.id}`, r.staff)).json<{ body: string }>().body).toBe('A fake hit.\nNext line.');

    expect((await call(r, 'DELETE', `/api/knowledge/${doc.id}`, r.admin)).json()).toEqual({ ok: true });
    expect((await call(r, 'GET', `/api/knowledge/${doc.id}`, r.staff)).statusCode).toBe(404);

    const rows = auditRows(r);
    expect(rows.map((a) => [a.action, a.target_kind, a.target_id, JSON.parse(a.detail)])).toEqual([
      ['knowledge.create', 'knowledge', String(doc.id), { source: 'pdf' }],
      ['knowledge.create', 'knowledge', String(owners.id), { source: 'text' }],
      ['knowledge.update', 'knowledge', String(doc.id), { fields: 'title' }],
      ['knowledge.review', 'knowledge', String(doc.id), {}],
      ['knowledge.create', 'knowledge', String(marked.id), { source: 'text' }],
      ['knowledge.delete', 'knowledge', String(doc.id), {}],
    ]);
    const everything = JSON.stringify(r.t.db.prepare('SELECT * FROM audit_log').all());
    for (const text of ['parking', 'Parking', 'Hours', 'weekdays', 'Marked', 'zanzibar']) expect(everything).not.toContain(text);

    // 200 documents at most: the 201st is refused.
    const raw = r.t.db.prepare(
      `INSERT INTO knowledge_docs (title, source, body, body_sha, status, reviewed_at, created_at, updated_at)
       VALUES ('Filler', 'text', 'w', 'x', 'synced', '2026-11-10T17:00:00.000Z', '2026-11-10T17:00:00.000Z', '2026-11-10T17:00:00.000Z')`,
    );
    const have = r.t.db.prepare('SELECT count(*) FROM knowledge_docs').pluck().get() as number;
    for (let i = have; i < 200; i += 1) raw.run();
    const full = await call(r, 'POST', '/api/knowledge', r.admin, input());
    expect(full.statusCode).toBe(409);
    expect(full.json()).toEqual({ error: 'knowledge_full' });
  });

  it('logs carry no title, body or query', async () => {
    const cap = captureLogger();
    const r = await rig(cap);
    const doc = await created(r, { title: 'Zephyrine lot', body: '# Quokka shuttle\n\nThe quokka shuttle stops by the door.' });
    expect((await call(r, 'GET', '/api/knowledge', r.staff)).statusCode).toBe(200);
    expect((await call(r, 'GET', `/api/knowledge/${doc.id}`, r.staff)).statusCode).toBe(200);
    const found = await call(r, 'POST', '/api/knowledge/search', r.staff, { q: 'quokka shuttle bellwether' });
    expect(found.json<{ passages: Passage[] }>().passages).toHaveLength(1);
    expect((await call(r, 'PUT', `/api/knowledge/${doc.id}`, r.admin, input({ title: 'Zephyrine lot two', body: 'Bellwether quokka.' }))).statusCode).toBe(200);
    expect((await call(r, 'POST', `/api/knowledge/${doc.id}/reviewed`, r.admin)).statusCode).toBe(200);
    expect((await call(r, 'POST', '/api/knowledge', r.admin, input({ title: `Zephyrine ${'x'.repeat(130)}` }))).statusCode).toBe(400);
    expect((await call(r, 'DELETE', `/api/knowledge/${doc.id}`, r.admin)).statusCode).toBe(200);

    const lines = cap.lines();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const text = JSON.stringify(line).toLowerCase();
      for (const word of ['zephyrine', 'quokka', 'shuttle', 'bellwether']) expect(text, `a log line carries "${word}"`).not.toContain(word);
    }
    // Each route's own line: the route, the status, document ids and the time it took, nothing else.
    const own = lines.filter((l) => typeof l.route === 'string' && (l.route as string).includes('/api/knowledge'));
    expect(own.map((l) => [l.route, l.status])).toEqual([
      ['POST /api/knowledge', 201],
      ['GET /api/knowledge', 200],
      ['GET /api/knowledge/:id', 200],
      ['POST /api/knowledge/search', 200],
      ['PUT /api/knowledge/:id', 200],
      ['POST /api/knowledge/:id/reviewed', 200],
      ['DELETE /api/knowledge/:id', 200],
    ]);
    for (const l of own) {
      const custom = Object.keys(l).filter((k) => !['level', 'time', 'pid', 'hostname', 'reqId', 'msg'].includes(k));
      for (const k of custom) expect(['route', 'status', 'ms', 'doc_id', 'doc_ids'], String(l.route)).toContain(k);
      expect(l.ms, String(l.route)).toEqual(expect.any(Number));
    }
    expect(own.find((l) => l.route === 'POST /api/knowledge/search')?.doc_ids).toEqual([doc.id]);
    expect(own.find((l) => l.route === 'PUT /api/knowledge/:id')?.doc_id).toBe(doc.id);
  });

  it('the atlantic seed writes four documents once, each passing detectOutbound', async () => {
    const r = await rig();
    seedAtlanticStaff(r.t.db);
    expect(seedAtlanticSetup(r.t.db).knowledge).toBe(4);
    const docs = (await call(r, 'GET', '/api/knowledge', r.staff)).json<{ docs: KnowledgeDoc[] }>().docs;
    expect(docs.map((d) => d.title).sort()).toEqual(['After-care: extractions', 'Cancellation and late arrivals', 'Location and parking', 'New patients — what to bring']);
    expect(ATLANTIC_KNOWLEDGE.map((d) => d.title).sort()).toEqual(docs.map((d) => d.title).sort());

    const humanName = humanFirstName(ATLANTIC_ASSISTANT);
    const staffNames = ATLANTIC_STAFF.flatMap((m) => [m.first_name, m.last_name]).filter((n) => n.length > 2);
    expect(staffNames.length).toBeGreaterThan(0);
    for (const d of docs) {
      expect(d, d.title).toMatchObject({ source: 'text', source_name: null, enabled: true, status: 'synced', review_every_days: 180 });
      expect(d.chunks, d.title).toBeGreaterThan(1);
      const { body } = (await call(r, 'GET', `/api/knowledge/${d.id}`, r.staff)).json<{ body: string }>();
      expect(body.length, d.title).toBeLessThanOrEqual(1500);
      expect(detectOutbound(`${d.title}\n${body}`, { humanName }), d.title).toEqual([]);
      // No amounts, prices or street numbers; no staff names; no promise of coverage; no line that diagnoses.
      expect(body, d.title).not.toMatch(/[\d$]/);
      for (const name of staffNames) expect(body, `${d.title}: a staff name`).not.toMatch(new RegExp(`\\b${name}\\b`, 'i'));
      expect(body, d.title).not.toMatch(/\bcover(s|ed|age)?\b/i);
      expect(body, d.title).not.toMatch(/\b(you have|you've got|it's a|it is a|that's a|es una|tiene)\b/i);
      expect(r.t.db.prepare('SELECT created_by FROM knowledge_docs WHERE id = ?').pluck().get(d.id), d.title).toBeNull();
    }
    // The scenarios that answer from the documents name the action.
    for (const key of ['hours_faq', 'post_op_checkin']) expect(getScenario(r.t.db, key)?.steps, key).toContain('@knowledge_lookup');

    // The next boot writes none, and neither does a boot after an admin deleted all four.
    expect(seedAtlanticSetup(r.t.db).knowledge).toBe(0);
    for (const d of docs) expect((await call(r, 'DELETE', `/api/knowledge/${d.id}`, r.admin)).statusCode).toBe(200);
    expect(seedAtlanticSetup(r.t.db).knowledge).toBe(0);
    expect((await call(r, 'GET', '/api/knowledge', r.staff)).json()).toEqual({ docs: [] });

    // An install where an admin added a document before the seed first ran: the seed writes none, and never will.
    const other = tmpDb();
    cleanups.push(() => other.cleanup());
    expect(createDoc(other.db, { title: 'Our own', source: 'text', source_name: null, body: 'Words.', enabled: true, review_every_days: 180 }, null)).not.toBe('full');
    expect(seedAtlanticSetup(other.db).knowledge).toBe(0);
    other.db.prepare('DELETE FROM knowledge_docs').run();
    expect(seedAtlanticSetup(other.db).knowledge).toBe(0);
  });

  it('the setup fingerprint moves when a document changes', async () => {
    const r = await rig();
    let last = setupFingerprint(r.t.db);
    const moved = (what: string): void => {
      const now = setupFingerprint(r.t.db);
      expect(now, what).not.toBe(last);
      last = now;
    };
    const same = (what: string): void => expect(setupFingerprint(r.t.db), what).toBe(last);

    const doc = await created(r);
    moved('a document added');
    await call(r, 'PUT', `/api/knowledge/${doc.id}`, r.admin, input({ title: 'Visitor parking' }));
    moved('its title');
    await call(r, 'PUT', `/api/knowledge/${doc.id}`, r.admin, input({ title: 'Visitor parking', body: 'Park behind the building.' }));
    moved('its body');
    await call(r, 'PUT', `/api/knowledge/${doc.id}`, r.admin, input({ title: 'Visitor parking', body: 'Park behind the building.', enabled: false }));
    moved('switched off');

    // What does not reach the model leaves it: the review interval, a review, the clock passing the review date.
    await call(r, 'PUT', `/api/knowledge/${doc.id}`, r.admin, input({ title: 'Visitor parking', body: 'Park behind the building.', enabled: false, review_every_days: 90 }));
    same('the review interval');
    await call(r, 'POST', `/api/knowledge/${doc.id}/reviewed`, r.admin);
    same('marked reviewed');
    at(400);
    expect((await call(r, 'GET', `/api/knowledge/${doc.id}`, r.staff)).json<{ doc: KnowledgeDoc }>().doc.status).toBe('out_of_date');
    same('out of date');

    await call(r, 'DELETE', `/api/knowledge/${doc.id}`, r.admin);
    moved('deleted');
  });
});
