import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, freezeClock, seedAgent, type CapturedLog, type TestApp } from '../../test/helpers.js';
import { MACROS_ROUTES, type Macro, type MacroInput, type MacrosApi, type TimelineEntry } from '../contracts.js';
import { addDraft, listMessages, openOperationsItem, openPatientConversation } from '../conversations/core.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { createMacro } from './store.js';

type Apply = MacrosApi['POST /api/inbox/:id/macros/:macroId']['res'];

let t: TestApp | undefined;
let restore: (() => void) | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  restore?.();
  restore = undefined;
});

async function setup(log?: CapturedLog) {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  t = await buildTestApp(log ? { log: log.log } : {});
  const db = t.db;
  const admin = seedAgent(db, { first_name: 'Oriel', last_name: 'Quast', role: 'admin' });
  const member = seedAgent(db, { first_name: 'Pell', last_name: 'Ruddock', role: 'staff' });
  createLabel(db, { key: 'balance', name: 'Balance', color: 'amber' });
  createLabel(db, { key: 'recall', name: 'Recall', color: 'blue' });
  createTeam(db, { key: 'billing', name: 'Billing' });
  const thread = openPatientConversation(db, { channel: 'sms', address: '+16025550142' }, { kind: 'system' }).conversation;
  return {
    t,
    db,
    admin,
    member,
    thread,
    owner: authCookie(t.app, db, { kind: 'owner' }),
    adminCookie: authCookie(t.app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    memberCookie: authCookie(t.app, db, { kind: 'staff', staff_id: member.id, role: 'staff' }),
  };
}
type S = Awaited<ReturnType<typeof setup>>;

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, cookie?: string, payload?: unknown) =>
  t!.app.inject({ method, url, ...(cookie ? { headers: { cookie } } : {}), ...(payload !== undefined ? { payload: payload as object } : {}) });

const valid = (over: Partial<MacroInput> = {}): MacroInput => ({ title: 'Balance reply', body: 'Hi {first_name}, thanks.', actions: [{ type: 'add_label', label: 'balance' }], ...over });

interface AuditRow {
  actor_kind: string;
  actor_id: number | null;
  action: string;
  target_kind: string | null;
  target_id: string | null;
  detail: Record<string, unknown>;
}
const macroAudit = (s: S): AuditRow[] =>
  (s.db.prepare("SELECT actor_kind, actor_id, action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'macro.%' ORDER BY id").all() as (Omit<AuditRow, 'detail'> & { detail: string })[]).map(
    (r) => ({ ...r, detail: JSON.parse(r.detail) as Record<string, unknown> }),
  );
const countMacros = (s: S): number => s.db.prepare('SELECT COUNT(*) FROM macros').pluck().get() as number;

describe('macro routes', () => {
  it('lists every route the contract names, each served', async () => {
    const s = await setup();
    const urls: Record<string, string> = {
      'GET /api/macros': '/api/macros',
      'POST /api/macros': '/api/macros',
      'PUT /api/macros/order': '/api/macros/order',
      'PUT /api/macros/:id': '/api/macros/1',
      'DELETE /api/macros/:id': '/api/macros/1',
      'POST /api/inbox/:id/macros/:macroId': `/api/inbox/${s.thread.id}/macros/1`,
    };
    expect(Object.keys(urls).sort()).toEqual([...MACROS_ROUTES].sort());
    for (const route of MACROS_ROUTES) {
      const [method, ] = route.split(' ') as ['GET' | 'POST' | 'PUT' | 'DELETE'];
      // Signed out: a guarded route answers 401, never 404 (an unregistered route would).
      expect((await call(method, urls[route]!)).statusCode, route).toBe(401);
    }
  });

  it('admins write, anyone applies; writes are audited without content', async () => {
    const s = await setup();
    const SECRET_TITLE = 'Zebra Quartz title';
    const SECRET_BODY = 'Hello {first_name}, quokka words';
    const SECRET_NOTE = 'private pangolin note';

    const created = await call('POST', '/api/macros', s.adminCookie, valid({ title: SECRET_TITLE, body: SECRET_BODY, actions: [{ type: 'add_label', label: 'balance' }, { type: 'add_note', body: SECRET_NOTE }] }));
    expect(created.statusCode).toBe(200);
    const first = created.json<{ macro: Macro }>().macro;
    expect(first).toMatchObject({ title: SECRET_TITLE, body: SECRET_BODY, position: 0 });
    const second = (await call('POST', '/api/macros', s.adminCookie, valid({ title: 'Second', body: '', actions: [{ type: 'resolve' }] }))).json<{ macro: Macro }>().macro;

    // Anyone signed in reads them, in the admin's order.
    for (const cookie of [s.adminCookie, s.memberCookie, s.owner]) {
      const list = await call('GET', '/api/macros', cookie);
      expect(list.statusCode).toBe(200);
      expect(list.json<{ macros: Macro[] }>().macros.map((m) => m.id)).toEqual([first.id, second.id]);
    }

    const edited = await call('PUT', `/api/macros/${first.id}`, s.adminCookie, valid({ title: SECRET_TITLE, body: 'Changed quokka words', actions: first.actions }));
    expect(edited.statusCode).toBe(200);
    expect(edited.json<{ macro: Macro }>().macro.body).toBe('Changed quokka words');
    // Nothing changed: still 200, and no audit row.
    expect((await call('PUT', `/api/macros/${first.id}`, s.adminCookie, valid({ title: SECRET_TITLE, body: 'Changed quokka words', actions: first.actions }))).statusCode).toBe(200);
    const reordered = await call('PUT', '/api/macros/order', s.adminCookie, { ids: [second.id, first.id] });
    expect(reordered.statusCode).toBe(200);
    expect(reordered.json<{ macros: Macro[] }>().macros.map((m) => m.id)).toEqual([second.id, first.id]);

    // A staff member applies it from a conversation: the label and note land, the reply comes back filled, nothing is sent.
    const messagesBefore = listMessages(s.db, s.thread.id).length;
    const applied = await call('POST', `/api/inbox/${s.thread.id}/macros/${first.id}`, s.memberCookie);
    expect(applied.statusCode).toBe(200);
    const body = applied.json<Apply>();
    expect(body.reply).toBe('Changed quokka words');
    expect(body.item.labels.map((l) => l.key)).toEqual(['balance']);
    expect(listMessages(s.db, s.thread.id).filter((m) => m.direction === 'out')).toEqual([]);
    expect(listMessages(s.db, s.thread.id)).toHaveLength(messagesBefore + 1);
    expect(s.db.prepare('SELECT COUNT(*) FROM send_log').pluck().get()).toBe(0);

    // The timeline says who applied a macro, never which.
    const thread = (await call('GET', `/api/inbox/${s.thread.id}`, s.memberCookie)).json<{ timeline: TimelineEntry[] }>();
    const entry = thread.timeline.find((e) => e.type === 'event' && e.text === 'Applied a macro');
    expect(entry).toMatchObject({ author: { kind: 'staff', id: s.member.id, name: 'Pell Ruddock' } });
    expect(JSON.stringify(thread.timeline.filter((e) => e.type === 'event'))).not.toContain('Zebra');

    expect((await call('DELETE', `/api/macros/${second.id}`, s.adminCookie)).json()).toEqual({ ok: true });
    expect((await call('GET', '/api/macros', s.memberCookie)).json<{ macros: Macro[] }>().macros.map((m) => m.id)).toEqual([first.id]);

    // The audit: action, target and detail keys; none of the words.
    const rows = macroAudit(s);
    expect(rows.map((r) => [r.action, r.target_kind, r.target_id, r.actor_kind, r.actor_id])).toEqual([
      ['macro.create', 'macro', String(first.id), 'staff', s.admin.id],
      ['macro.create', 'macro', String(second.id), 'staff', s.admin.id],
      ['macro.update', 'macro', String(first.id), 'staff', s.admin.id],
      ['macro.reorder', 'macro', 'order', 'staff', s.admin.id],
      ['macro.delete', 'macro', String(second.id), 'staff', s.admin.id],
    ]);
    expect(rows.map((r) => r.detail)).toEqual([{}, {}, { fields: 'body' }, {}, {}]);
    const everything = JSON.stringify(s.db.prepare('SELECT * FROM audit_log').all());
    for (const word of [SECRET_TITLE, 'quokka', SECRET_NOTE, 'Zebra', 'pangolin', 'balance']) expect(everything, word).not.toContain(word);
  });

  it('only admins write macros: staff get 403, the signed-out 401, and nothing changes', async () => {
    const s = await setup();
    const m = createMacro(s.db, valid());
    const other = createMacro(s.db, valid({ title: 'Other' }));
    const writes: [string, string, unknown][] = [
      ['POST', '/api/macros', valid({ title: 'New one' })],
      ['PUT', '/api/macros/order', { ids: [other.id, m.id] }],
      ['PUT', `/api/macros/${m.id}`, valid({ title: 'Renamed' })],
      ['DELETE', `/api/macros/${m.id}`, undefined],
    ];
    for (const [method, url, payload] of writes) {
      for (const [who, cookie, status] of [['staff', s.memberCookie, 403], ['signed out', undefined, 401]] as const) {
        const res = await call(method as 'POST', url, cookie, payload);
        expect(res.statusCode, `${method} ${url} as ${who}`).toBe(status);
      }
    }
    expect(countMacros(s)).toBe(2);
    expect((await call('GET', '/api/macros', s.owner)).json<{ macros: Macro[] }>().macros.map((x) => x.title)).toEqual(['Balance reply', 'Other']);
    expect(macroAudit(s)).toEqual([]);
    // The owner is an admin and writes (break-glass), audited as such.
    expect((await call('POST', '/api/macros', s.owner, valid({ title: 'By owner' }))).statusCode).toBe(200);
    expect(macroAudit(s).map((r) => [r.action, r.actor_kind, r.actor_id])).toEqual([['macro.create', 'break_glass', null]]);
  });

  it('applying is for staff members: the owner gets 403, the signed-out 401, and nothing is written', async () => {
    const s = await setup();
    const m = createMacro(s.db, valid({ body: '', actions: [{ type: 'set_priority', priority: 'urgent' }] }));
    const url = `/api/inbox/${s.thread.id}/macros/${m.id}`;
    const eventsBefore = s.db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get();
    expect((await call('POST', url, s.owner)).statusCode).toBe(403);
    expect((await call('POST', url)).statusCode).toBe(401);
    expect(s.db.prepare('SELECT COUNT(*) FROM conversation_events').pluck().get()).toBe(eventsBefore);
    expect(s.db.prepare('SELECT priority FROM conversations WHERE id = ?').pluck().get(s.thread.id)).toBe('normal');
    // Staff admins are staff members too.
    expect((await call('POST', url, s.adminCookie)).statusCode).toBe(200);
  });

  it('answers each refusal with its code and the field, never a value', async () => {
    const s = await setup();
    const existing = createMacro(s.db, valid({ title: 'Taken' }));
    const post = async (body: unknown) => {
      const res = await call('POST', '/api/macros', s.adminCookie, body);
      return { status: res.statusCode, body: res.json<{ error: string; message?: string }>(), text: res.body };
    };
    const SECRET = 'wombat-secret-text';

    const cases: [string, unknown, number, string, string | undefined][] = [
      ['a title too long', valid({ title: 'a'.repeat(61) }), 400, 'invalid_request', 'invalid: title'],
      ['an empty title', valid({ title: ' ' }), 400, 'invalid_request', 'invalid: title'],
      ['a body too long', valid({ body: 'a'.repeat(1601) }), 400, 'invalid_request', 'invalid: body'],
      ['six actions', valid({ actions: Array.from({ length: 6 }, () => ({ type: 'assign_to_me' as const })) }), 400, 'invalid_request', 'invalid: actions'],
      ['a note too long', valid({ body: '', actions: [{ type: 'add_note', body: SECRET.repeat(100) }] }), 400, 'invalid_request', 'invalid: actions.0.body'],
      ['an unknown key', { ...valid(), [SECRET]: 1 }, 400, 'invalid_request', 'invalid: body'],
      ['an unknown placeholder', valid({ body: `Hi {${SECRET}}` }), 400, 'unknown_placeholder', 'invalid: body'],
      ['nothing to do', valid({ body: '', actions: [] }), 400, 'empty_macro', undefined],
      ['a resolve with a reply', valid({ body: 'Done', actions: [{ type: 'resolve' }] }), 400, 'resolve_with_reply', 'invalid: body'],
      ['a resolve not last', valid({ body: '', actions: [{ type: 'resolve' }, { type: 'assign_to_me' }] }), 400, 'resolve_with_reply', 'invalid: actions'],
      ['an unknown label', valid({ actions: [{ type: 'add_label', label: SECRET }] }), 400, 'unknown_label', 'invalid: actions.0'],
      ['an unknown team', valid({ actions: [{ type: 'set_team', team: SECRET }] }), 400, 'unknown_team', 'invalid: actions.0'],
      ['a title in use, in another case', valid({ title: 'TAKEN' }), 409, 'macro_exists', 'invalid: title'],
    ];
    for (const [name, body, status, code, message] of cases) {
      const res = await post(body);
      expect({ name, status: res.status, error: res.body.error, message: res.body.message }, name).toEqual({ name, status, error: code, message });
      expect(res.text, name).not.toContain(SECRET);
      expect(res.text, name).not.toContain('Balance reply');
    }
    expect(countMacros(s)).toBe(1);

    // The 51st macro.
    for (let i = 1; i < 50; i++) createMacro(s.db, valid({ title: `Filler ${i}` }));
    const full = await post(valid({ title: 'One too many' }));
    expect([full.status, full.body.error]).toEqual([409, 'macros_full']);
    expect(countMacros(s)).toBe(50);

    // An update takes the same rules, and a missing macro is 404 whatever the id looks like.
    const put = (id: string | number, body: unknown) => call('PUT', `/api/macros/${id}`, s.adminCookie, body);
    expect((await put(existing.id, valid({ title: 'Filler 3' }))).json()).toEqual({ error: 'macro_exists', message: 'invalid: title' });
    expect((await put(existing.id, valid({ body: '{nope}' }))).json()).toMatchObject({ error: 'unknown_placeholder' });
    expect((await put(9999, valid())).statusCode).toBe(404);
    expect((await put('abc', valid())).statusCode).toBe(404);
    expect((await call('DELETE', '/api/macros/9999', s.adminCookie)).statusCode).toBe(404);
    expect((await call('DELETE', '/api/macros/abc', s.adminCookie)).statusCode).toBe(404);

    // The order names every macro once.
    const ids = (await call('GET', '/api/macros', s.adminCookie)).json<{ macros: Macro[] }>().macros.map((m) => m.id);
    for (const bad of [ids.slice(1), [...ids, ids[0]], [...ids.slice(1), 99_999]]) {
      const res = await call('PUT', '/api/macros/order', s.adminCookie, { ids: bad });
      expect([res.statusCode, res.json<{ error: string }>().error]).toEqual([400, 'invalid_order']);
    }
    for (const bad of [{}, { ids: 'x' }, { ids: ['1'] }, { ids, extra: 1 }]) {
      const res = await call('PUT', '/api/macros/order', s.adminCookie, bad);
      expect([res.statusCode, res.json<{ error: string }>().error]).toEqual([400, 'invalid_request']);
    }
    // No refused write was audited.
    expect(macroAudit(s)).toEqual([]);
  });

  it('applying answers 404, 409 macro_stale and 409 pending_draft, and a refusal writes nothing', async () => {
    const s = await setup();
    const stale = createMacro(s.db, valid({ title: 'Stale', body: 'Hi', actions: [{ type: 'set_priority', priority: 'urgent' }, { type: 'add_label', label: 'recall' }] }));
    const closer = createMacro(s.db, valid({ title: 'Close', body: '', actions: [{ type: 'set_priority', priority: 'urgent' }, { type: 'resolve' }] }));
    const apply = async (conversation: number, macro: number) => {
      const res = await call('POST', `/api/inbox/${conversation}/macros/${macro}`, s.memberCookie);
      return [res.statusCode, res.json<{ error?: string }>().error] as const;
    };
    expect(await apply(9999, stale.id)).toEqual([404, 'not_found']);
    expect(await apply(s.thread.id, 9999)).toEqual([404, 'not_found']);
    expect(await apply(s.thread.id, Number.NaN)).toEqual([404, 'not_found']);

    const snapshot = () => JSON.stringify([s.db.prepare('SELECT * FROM conversations').all(), s.db.prepare('SELECT * FROM conversation_events').all(), s.db.prepare('SELECT * FROM conversation_labels').all()]);
    const before = snapshot();
    s.db.prepare("DELETE FROM labels WHERE key = 'recall'").run();
    expect(await apply(s.thread.id, stale.id)).toEqual([409, 'macro_stale']);
    addDraft(s.db, s.thread.id, 'Friday at 9?', { kind: 'assistant' });
    const withDraft = snapshot();
    expect(await apply(s.thread.id, closer.id)).toEqual([409, 'pending_draft']);
    expect(snapshot()).toBe(withDraft);
    expect(withDraft).not.toBe(before);
  });

  it('an operations item takes the actions and returns no reply', async () => {
    const s = await setup();
    const item = openOperationsItem(s.db, { ops_type: 'exception', title: 'Sync failed', payload: {} }, { kind: 'system' }).conversation;
    const m = createMacro(s.db, valid({ body: 'Hi {practice_name}', actions: [{ type: 'assign_to_me' }] }));
    const res = await call('POST', `/api/inbox/${item.id}/macros/${m.id}`, s.memberCookie);
    expect(res.statusCode).toBe(200);
    expect(res.json<Apply>()).toMatchObject({ reply: null, item: { assignee: { id: s.member.id } } });
  });

  it('no title, reply, note, label or team reaches a log line, and the macro routes log route, status, ms and ids', async () => {
    const cap = captureLogger();
    const s = await setup(cap);
    const WORDS = ['Zebra Quartz', 'quokka words', 'pangolin note'];
    const made = await call('POST', '/api/macros', s.adminCookie, valid({ title: WORDS[0]!, body: `Hi {first_name} ${WORDS[1]!}`, actions: [{ type: 'add_note', body: WORDS[2]! }, { type: 'add_label', label: 'balance' }, { type: 'set_team', team: 'billing' }] }));
    expect(made.statusCode).toBe(200);
    const m = made.json<{ macro: Macro }>().macro;
    await call('PUT', `/api/macros/${m.id}`, s.adminCookie, valid({ title: WORDS[0]!, body: `Hi ${WORDS[1]!}!`, actions: m.actions }));
    await call('POST', '/api/macros', s.adminCookie, valid({ title: WORDS[0]!.toUpperCase(), body: WORDS[1]! }));
    const applied = await call('POST', `/api/inbox/${s.thread.id}/macros/${m.id}`, s.memberCookie);
    expect(applied.statusCode).toBe(200);
    // The answer does carry the words: the check below would pass on an empty answer otherwise.
    expect(applied.json<Apply>().reply).toContain('quokka words');

    const lines = cap.lines();
    expect(lines.length).toBeGreaterThan(0);
    for (const word of [...WORDS, 'billing', 'balance']) expect(cap.text(), word).not.toContain(word);

    const own = lines.filter((l) => typeof l.route === 'string' && l.route.includes('macros'));
    expect(own.map((l) => [l.route, l.status])).toEqual([
      ['POST /api/macros', 200],
      ['PUT /api/macros/:id', 200],
      ['POST /api/macros', 409],
      ['POST /api/inbox/:id/macros/:macroId', 200],
    ]);
    for (const l of own) {
      const custom = Object.keys(l).filter((k) => !['level', 'time', 'pid', 'hostname', 'reqId', 'msg'].includes(k));
      expect(custom.every((k) => ['route', 'status', 'ms', 'macro_id', 'conversation_id'].includes(k)), JSON.stringify(custom)).toBe(true);
      expect(l.ms).toEqual(expect.any(Number));
    }
    expect(own.at(-1)).toMatchObject({ macro_id: m.id, conversation_id: s.thread.id });
  });
});
