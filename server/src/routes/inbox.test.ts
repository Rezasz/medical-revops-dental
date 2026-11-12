import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, captureLogger, seedAgent, type CapturedLog, type TestApp } from '../../test/helpers.js';
import type { Channel, ConversationRow, GateDecision, InboxItem, TimelineEntry } from '../contracts.js';
import { INBOX_ROUTES, PRACTICE_TIME_ZONE, type PracticeProfile } from '../contracts.js';
import { addDraft, addLabel, getConversation, getMessage, openOperationsItem, recordInbound } from '../conversations/core.js';
import { createLabel, createTeam } from '../conversations/teams.js';
import { applyFull } from '../crm/store.js';
import { createIntegration, setEnabled } from '../integrations/store.js';
import type { Patient } from '../integrations/contracts/pms.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import { zonedInstant } from '../lib/time.js';
import { DEFAULT_PRACTICE_PROFILE, savePracticeProfile } from '../practice/profile.js';
import type { ChannelProvider } from '../channels/types.js';

const profile: PracticeProfile = {
  ...DEFAULT_PRACTICE_PROFILE,
  hours: {
    mon: { open: '08:00', close: '17:00' },
    tue: { open: '08:00', close: '17:00' },
    wed: { open: '08:00', close: '17:00' },
    thu: { open: '08:00', close: '17:00' },
    fri: { open: '08:00', close: '17:00' },
    sat: { open: '09:00', close: '13:00' },
    sun: null,
  },
  holidays: [],
};

const PHONE = '+16025550142';
const WA_PHONE = '+14805550143';
const EMAIL = 'wren.halloway@example.com';
const PRIVATE_TEXT = 'Zelda Quimby asked about root canal costs 6025550199';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.cleanup();
  t = undefined;
  setClockForTests(null);
});

let clockMs = 0;
const at = (time: string): void => {
  clockMs = zonedInstant('2026-11-10', time, PRACTICE_TIME_ZONE).getTime();
};

interface Sent {
  channel: Channel;
  to: string;
  body: string;
  subject: string | null;
}

async function setup() {
  at('09:00');
  setClockForTests(() => clockMs);
  const log: CapturedLog = captureLogger();
  log.log.level = 'debug';
  t = await buildTestApp({ log: log.log });
  const { app, db, deps } = t;
  savePracticeProfile(db, profile);
  const sent: Sent[] = [];
  const provider = (channel: Channel): ChannelProvider => ({
    channel,
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ channel, to, body: content.body, subject: content.subject ?? null });
      return { provider_message_id: `prov_${sent.length}` };
    },
  });
  deps.channels = { forChannel: (c) => (c === 'sms' || c === 'whatsapp' || c === 'email' ? provider(c) : null), reload: () => {}, webhookSecret: () => null };
  const quill = seedAgent(db, { first_name: 'Quill', last_name: 'Tester', role: 'staff' });
  const brio = seedAgent(db, { first_name: 'Brio', last_name: 'Tester', role: 'staff' });
  const cookie = authCookie(app, db, { kind: 'staff', staff_id: quill.id, role: 'staff' });
  const brioCookie = authCookie(app, db, { kind: 'staff', staff_id: brio.id, role: 'staff' });
  const owner = authCookie(app, db, { kind: 'owner' });
  const call = (method: 'GET' | 'POST', url: string, who?: string, payload?: unknown) =>
    app.inject({ method, url, ...(who ? { headers: { cookie: who } } : {}), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { app, db, log, sent, quill, brio, cookie, brioCookie, owner, call };
}

let seq = 0;
const patientWrites = (db: TestApp['db'], address = PHONE, channel: Channel = 'sms', body = PRIVATE_TEXT, subject: string | null = null): ConversationRow =>
  recordInbound(db, { channel, address, body, subject, provider_message_id: channel === 'email' ? `<r${(seq += 1)}@example.com>` : `r-${(seq += 1)}` }).conversation;

describe('the inbox routes', () => {
  it('every inbox route needs a signed-in staff member', async () => {
    const { db, call, cookie, owner } = await setup();
    const c = patientWrites(db);
    const draft = addDraft(db, c.id, 'Draft words.', { kind: 'assistant' });
    const bodies: Record<string, unknown> = {
      'POST /api/inbox/:id/reply': { body: 'Hello', client_ref: 'ref-auth-1' },
      'POST /api/inbox/:id/notes': { body: 'A note' },
      'POST /api/inbox/:id/drafts/:messageId/approve': { client_ref: 'ref-auth-2' },
      'POST /api/inbox/:id/assign': { staff_id: null },
      'POST /api/inbox/:id/team': { team_key: null },
      'POST /api/inbox/:id/labels': { add: [] },
      'POST /api/inbox/:id/priority': { priority: 'normal' },
      'POST /api/inbox/:id/status': { status: 'open' },
      'POST /api/inbox/:id/assistant': { mode: 'on' },
      'POST /api/inbox/:id/patient': { patient_id: null },
      'POST /api/inbox/start': { patient_id: 'pat_none', channel: 'sms' },
    };
    const urlOf = (route: string) => route.split(' ')[1]!.replace(':messageId', String(draft.id)).replace(':id', String(c.id));
    expect(INBOX_ROUTES).toHaveLength(15);
    for (const route of INBOX_ROUTES) {
      const [method] = route.split(' ') as ['GET' | 'POST'];
      const url = urlOf(route);
      const signedOut = await call(method, url, undefined, bodies[route]);
      expect(signedOut.statusCode, `${route} signed out`).toBe(401);
      expect(signedOut.json(), route).toEqual({ error: 'unauthorized' });
    }
    // staff of either role get in: the answer is the route's own, never 401 or 403
    for (const route of INBOX_ROUTES) {
      const [method] = route.split(' ') as ['GET' | 'POST'];
      if (route.endsWith('/discard')) continue; // settles the draft: checked below
      const res = await call(method, urlOf(route), cookie, bodies[route]);
      expect([401, 403], `${route}`).not.toContain(res.statusCode);
      expect(res.statusCode, `${route}`).toBeLessThan(500);
    }
    // the owner (break-glass) reads: the three GETs answer, and each of the twelve writes is 403
    for (const route of INBOX_ROUTES) {
      const [method] = route.split(' ') as ['GET' | 'POST'];
      const res = await call(method, urlOf(route), owner, bodies[route]);
      if (method === 'GET') expect(res.statusCode, `${route} owner`).toBe(200);
      else expect([res.statusCode, res.json()], `${route} owner`).toEqual([403, { error: 'forbidden' }]);
    }
    expect(INBOX_ROUTES.filter((r) => r.startsWith('POST '))).toHaveLength(12);
    expect((await call('GET', '/api/inbox', owner)).statusCode).toBe(200);
    expect((await call('GET', `/api/inbox/${c.id}`, owner)).statusCode).toBe(200);
    expect((await call('POST', urlOf('POST /api/inbox/:id/drafts/:messageId/discard'), cookie)).statusCode).toBeLessThan(500);
    // an administrator is staff too
    const admin = seedAgent(db, { role: 'admin', first_name: 'Odile', last_name: 'Marsh' });
    const adminCookie = authCookie(t!.app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
    expect((await call('GET', '/api/inbox', adminCookie)).statusCode).toBe(200);
  });

  it('lists the views and filters, and opens a thread with its timeline', async () => {
    const { db, call, cookie, quill, brioCookie, brio } = await setup();
    createTeam(db, { key: 'front_desk', name: 'Front desk' });
    createLabel(db, { key: 'new_patient', name: 'New patient', color: 'blue' });
    const a = patientWrites(db, PHONE, 'sms', 'Can I move my cleaning?');
    at('09:01');
    const b = patientWrites(db, '+16235550144', 'sms', 'Do you take my insurance?');
    const ops = openOperationsItem(db, { ops_type: 'exception', title: 'Sync failed', payload: { reason: 'timeout' } }, { kind: 'system' }).conversation;
    let res = await call('POST', `/api/inbox/${a.id}/assign`, cookie, { staff_id: quill.id });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { item: InboxItem }).item.assignee).toEqual({ id: quill.id, name: 'Quill Tester' });
    await call('POST', `/api/inbox/${b.id}/assign`, cookie, { staff_id: brio.id });
    addLabel(db, a.id, 'new_patient', { kind: 'system' });

    res = await call('GET', '/api/inbox?view=mine', cookie);
    expect(res.statusCode).toBe(200);
    const list = res.json() as { items: InboxItem[]; next_cursor: string | null; counts: Record<string, number> };
    expect(list.items.map((i) => i.id)).toEqual([a.id]);
    expect(list.items[0]).toMatchObject({ title: '(602) 555-0142', preview: 'Can I move my cleaning?', channel: 'sms', labels: [{ key: 'new_patient', name: 'New patient', color: 'blue' }] });
    expect(list.counts).toEqual({ mine: 1, unassigned: 1, all: 3 });
    expect(list.next_cursor).toBeNull();
    expect(((await call('GET', '/api/inbox?view=mine', brioCookie)).json() as typeof list).items.map((i) => i.id)).toEqual([b.id]);
    expect(((await call('GET', '/api/inbox?kind=operations', cookie)).json() as typeof list).items.map((i) => i.id)).toEqual([ops.id]);
    expect(((await call('GET', '/api/inbox?label=new_patient&q=0142', cookie)).json() as typeof list).items.map((i) => i.id)).toEqual([a.id]);
    // paging
    const first = (await call('GET', '/api/inbox?limit=2', cookie)).json() as typeof list;
    expect(first.items).toHaveLength(2);
    expect(first.next_cursor).toBeTypeOf('string');
    const second = (await call('GET', `/api/inbox?limit=2&cursor=${first.next_cursor}`, cookie)).json() as typeof list;
    expect([...first.items, ...second.items].map((i) => i.id).sort()).toEqual([a.id, b.id, ops.id].sort());
    expect(second.next_cursor).toBeNull();

    // the thread
    const detail = await call('GET', `/api/inbox/${a.id}`, cookie);
    expect(detail.statusCode).toBe(200);
    const thread = detail.json() as { conversation: InboxItem & { patient_id: string | null; identity: string; address: string | null; payload: unknown }; timeline: TimelineEntry[]; next_before: string | null };
    expect(thread.conversation).toMatchObject({ id: a.id, patient_id: null, identity: 'unknown', address: PHONE, payload: {}, title: '(602) 555-0142' });
    expect(thread.timeline.map((e) => e.type)).toEqual(['event', 'message', 'event', 'event']); // created, the message, the assignment, the label
    expect(thread.next_before).toBeNull();
    const opsDetail = (await call('GET', `/api/inbox/${ops.id}`, cookie)).json() as typeof thread;
    expect(opsDetail.conversation).toMatchObject({ kind: 'operations', payload: { reason: 'timeout' }, address: null });
    // a page of the timeline goes back with `before`
    const paged = (await call('GET', `/api/inbox/${a.id}?limit=1`, cookie)).json() as typeof thread;
    expect(paged.timeline).toHaveLength(1);
    expect(paged.next_before).toBe(paged.timeline[0]!.id);
    const older = (await call('GET', `/api/inbox/${a.id}?limit=5&before=${paged.next_before}`, cookie)).json() as typeof thread;
    expect(older.timeline.map((e) => e.type)).toEqual(['event', 'message', 'event']);

    // bad input is a 400 that names fields only
    for (const query of ['view=everything', 'status=gone', 'kind=x', 'limit=0', 'limit=101', 'limit=abc', 'cursor=', 'cursor=not-ours']) {
      const bad = await call('GET', `/api/inbox?${query}`, cookie);
      expect(bad.statusCode, query).toBe(400);
      expect(bad.json(), query).toMatchObject({ error: 'invalid_request' });
      expect(bad.body, query).not.toContain('not-ours');
    }
    expect((await call('GET', `/api/inbox/${a.id}?before=nonsense`, cookie)).statusCode).toBe(400);
    expect((await call('GET', `/api/inbox/${a.id}?before=m:99999`, cookie)).statusCode).toBe(400);
    expect((await call('GET', `/api/inbox/${a.id}?limit=0`, cookie)).statusCode).toBe(400);
  });

  it("a thread's conversation carries ops_type: the item's type for an operations item, null for a patient's thread", async () => {
    const { db, call, cookie } = await setup();
    const patient = patientWrites(db, PHONE, 'sms', 'Can I move my cleaning?');
    const ops = openOperationsItem(db, { ops_type: 'exc_frobnicate', title: 'Gizmo is crooked', payload: { check: 'frobnicate' } }, { kind: 'system' }).conversation;
    type Thread = { conversation: { ops_type: string | null } };
    expect(((await call('GET', `/api/inbox/${ops.id}`, cookie)).json() as Thread).conversation.ops_type).toBe('exc_frobnicate');
    expect(((await call('GET', `/api/inbox/${patient.id}`, cookie)).json() as Thread).conversation.ops_type).toBeNull();
  });

  it('opening a thread is audited once per ten minutes, with no message text', async () => {
    const { db, call, cookie, owner, quill, log } = await setup();
    const c = patientWrites(db);
    const views = () =>
      db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'conversation.view' ORDER BY id").all() as {
        actor_kind: string;
        actor_id: number | null;
        target_kind: string;
        target_id: string;
        detail: string;
      }[];

    // polling the list is not audited
    for (let i = 0; i < 3; i += 1) await call('GET', '/api/inbox', cookie);
    expect(views()).toEqual([]);

    expect((await call('GET', `/api/inbox/${c.id}`, cookie)).statusCode).toBe(200);
    expect(views()).toEqual([{ actor_kind: 'staff', actor_id: quill.id, target_kind: 'conversation', target_id: String(c.id), detail: '{}' }]);
    // opened again within ten minutes: still one; an older page of the timeline is not an opening either
    clockMs += 9 * 60_000;
    await call('GET', `/api/inbox/${c.id}`, cookie);
    await call('GET', `/api/inbox/${c.id}?before=m:99999`, cookie);
    expect(views()).toHaveLength(1);
    // another caller is audited on their own, the owner as break-glass
    expect((await call('GET', `/api/inbox/${c.id}`, owner)).statusCode).toBe(200);
    expect(views().map((v) => [v.actor_kind, v.actor_id])).toEqual([['staff', quill.id], ['break_glass', null]]);
    // after ten minutes the same caller is audited again
    clockMs += 2 * 60_000;
    await call('GET', `/api/inbox/${c.id}`, cookie);
    expect(views()).toHaveLength(3);
    // a thread that is not there is not audited
    expect((await call('GET', '/api/inbox/99999', cookie)).statusCode).toBe(404);
    expect(views()).toHaveLength(3);

    // the log and the audit rows carry ids, never what the patient wrote
    const everything = JSON.stringify(db.prepare('SELECT * FROM audit_log').all()) + log.text();
    expect(everything).not.toContain('Zelda');
    expect(everything).not.toContain('root canal');
    expect(everything).not.toContain('6025550199');
    expect(everything).not.toContain(PHONE);
  });

  it('the owner reads the inbox, each opening audited, and every write answers 403 and changes nothing', async () => {
    const { db, call, cookie, owner, quill, sent } = await setup();
    createTeam(db, { key: 'front_desk', name: 'Front desk' });
    createLabel(db, { key: 'new_patient', name: 'New patient', color: 'blue' });
    mirror(db, [person({ id: 'pat_o1', first_name: 'Odalys', last_name: 'Fernsby', phone: PHONE })]);
    const c = patientWrites(db);
    const draft = addDraft(db, c.id, 'Friday at 9?', { kind: 'assistant' });
    at('09:05');

    // the owner lists and opens; the opening is audited as break-glass
    const list = await call('GET', '/api/inbox', owner);
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: InboxItem[] }).items.map((i) => i.id)).toEqual([c.id]);
    const opened = await call('GET', `/api/inbox/${c.id}`, owner);
    expect(opened.statusCode).toBe(200);
    expect((opened.json() as { timeline: TimelineEntry[] }).timeline.length).toBeGreaterThan(0);
    const views = () => db.prepare("SELECT actor_kind, actor_id, target_kind, target_id FROM audit_log WHERE action = 'conversation.view' ORDER BY id").all();
    expect(views()).toEqual([{ actor_kind: 'break_glass', actor_id: null, target_kind: 'conversation', target_id: String(c.id) }]);

    // every write: 403, and nothing in the conversation, its messages, events, sends or audit moves
    const state = () => ({
      conversation: getConversation(db, c.id),
      messages: db.prepare('SELECT * FROM conversation_messages ORDER BY id').all(),
      events: db.prepare('SELECT * FROM conversation_events ORDER BY id').all(),
      labels: db.prepare('SELECT * FROM conversation_labels ORDER BY conversation_id, label_id').all(),
      sends: db.prepare('SELECT * FROM send_log ORDER BY id').all(),
      audit: db.prepare("SELECT * FROM audit_log WHERE action NOT IN ('conversation.view', 'conversation.list') ORDER BY id").all(),
    });
    const before = state();
    const writes: [string, unknown][] = [
      [`/api/inbox/${c.id}/reply`, { body: 'Friday at 9 is open.', client_ref: 'owner-1' }],
      [`/api/inbox/${c.id}/notes`, { body: 'Owner note.' }],
      [`/api/inbox/${c.id}/drafts/${draft.id}/approve`, { client_ref: 'owner-2' }],
      [`/api/inbox/${c.id}/drafts/${draft.id}/discard`, undefined],
      [`/api/inbox/${c.id}/assign`, { staff_id: quill.id }],
      [`/api/inbox/${c.id}/team`, { team_key: 'front_desk' }],
      [`/api/inbox/${c.id}/labels`, { add: ['new_patient'] }],
      [`/api/inbox/${c.id}/priority`, { priority: 'urgent' }],
      [`/api/inbox/${c.id}/status`, { status: 'snoozed', snoozed_until: '2026-11-11T16:00:00.000Z' }],
      [`/api/inbox/${c.id}/assistant`, { mode: 'off' }],
      [`/api/inbox/${c.id}/patient`, { patient_id: 'pat_o1' }],
    ];
    expect(writes).toHaveLength(11);
    for (const [url, body] of writes) {
      const res = await call('POST', url, owner, body);
      expect([res.statusCode, res.json()], url).toEqual([403, { error: 'forbidden' }]);
    }
    expect(state()).toEqual(before);
    expect(sent).toEqual([]);
    expect(getMessage(db, draft.id)?.draft_state).toBe('pending');

    // the same writes are a staff member's to make
    expect((await call('POST', `/api/inbox/${c.id}/priority`, cookie, { priority: 'urgent' })).statusCode).toBe(200);
    expect((await call('POST', `/api/inbox/${c.id}/reply`, cookie, { body: 'Friday at 9 is open.', client_ref: 'staff-1' })).statusCode).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("an owner's list reads are audited at most once per ten minutes, and a staff member's never", async () => {
    const { db, call, cookie, brioCookie, owner } = await setup();
    const c = patientWrites(db);
    const lists = () => db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'conversation.list' ORDER BY id").all();
    const OWNER_ROW = { actor_kind: 'break_glass', actor_id: null, target_kind: null, target_id: null, detail: '{}' };

    // staff poll the list: never audited
    for (let i = 0; i < 3; i += 1) {
      expect((await call('GET', '/api/inbox', cookie)).statusCode).toBe(200);
      expect((await call('GET', '/api/inbox?view=unassigned', brioCookie)).statusCode).toBe(200);
    }
    expect(lists()).toEqual([]);

    // the owner's first list read is audited, with no target and no details
    expect((await call('GET', '/api/inbox', owner)).statusCode).toBe(200);
    expect(lists()).toEqual([OWNER_ROW]);
    // more reads within ten minutes, any view or filter: still one
    clockMs += 4 * 60_000;
    expect((await call('GET', '/api/inbox?view=unassigned', owner)).statusCode).toBe(200);
    clockMs += 5 * 60_000;
    expect((await call('GET', '/api/inbox?status=resolved', owner)).statusCode).toBe(200);
    expect(lists()).toHaveLength(1);
    // opening a thread is a view, not a list read
    expect((await call('GET', `/api/inbox/${c.id}`, owner)).statusCode).toBe(200);
    expect(lists()).toHaveLength(1);

    // past ten minutes since the audited read: a refused query lists nothing and is not audited; the next read is
    clockMs += 2 * 60_000;
    expect((await call('GET', '/api/inbox?view=everything', owner)).statusCode).toBe(400);
    expect(lists()).toHaveLength(1);
    // a query the schema accepts but the list refuses: the audit follows a successful list only
    expect((await call('GET', '/api/inbox?cursor=not-a-cursor', owner)).statusCode).toBe(400);
    expect(lists()).toHaveLength(1);
    expect((await call('GET', '/api/inbox', owner)).statusCode).toBe(200);
    expect(lists()).toEqual([OWNER_ROW, OWNER_ROW]);
    // and staff reads in between still add nothing
    await call('GET', '/api/inbox', cookie);
    expect(lists()).toHaveLength(2);

    // the throttle runs on real time, like the audit stamp: a demo offset of days moves neither
    clockMs += 11 * 60_000;
    setDemoOffsetMs(3 * 24 * 60 * 60_000);
    expect((await call('GET', '/api/inbox', owner)).statusCode).toBe(200);
    expect(lists()).toHaveLength(3);
    clockMs += 60_000;
    expect((await call('GET', '/api/inbox', owner)).statusCode).toBe(200);
    expect(lists()).toHaveLength(3);
  });

  it('reply length is checked per channel', async () => {
    const { db, call, cookie, sent } = await setup();
    const sms = patientWrites(db, PHONE, 'sms');
    const wa = patientWrites(db, WA_PHONE, 'whatsapp');
    const mail = patientWrites(db, EMAIL, 'email', 'Is Friday open?', 'Cleaning question');
    const social = openOperationsItem(db, { ops_type: 'exception', title: 'x', payload: {} }, { kind: 'system' }).conversation;
    let n = 0;
    const reply = (id: number, body: string, extra: Record<string, unknown> = {}) => call('POST', `/api/inbox/${id}/reply`, cookie, { body, client_ref: `len-${(n += 1)}`, ...extra });
    const x = (len: number) => 'x'.repeat(len);

    at('09:05');
    const ok = await reply(sms.id, x(1600));
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { decision: GateDecision }).decision.outcome).toBe('sent');
    expect(sent).toHaveLength(1);
    for (const [id, max] of [[sms.id, 1600], [wa.id, 4096], [mail.id, 20_000]] as const) {
      const over = await reply(id, x(max + 1));
      expect(over.statusCode, `over ${max}`).toBe(400);
      expect(over.json()).toEqual({ error: 'invalid_request', message: 'invalid: body' });
      expect(over.body).not.toContain('xxxx');
    }
    // the cap is the channel's: WhatsApp takes what SMS does not; email takes a long one (and its thread's subject)
    const waLong = await reply(wa.id, x(4096));
    expect(waLong.statusCode).toBe(200);
    expect((waLong.json() as { decision: GateDecision }).decision).toMatchObject({ outcome: 'blocked', reason: 'not_allowlisted' }); // a block is an answer
    const mailLong = await reply(mail.id, x(20_000));
    expect(mailLong.statusCode).toBe(200);
    expect((mailLong.json() as { decision: GateDecision }).decision.outcome).toBe('sent');
    expect(sent.at(-1)).toMatchObject({ channel: 'email', to: EMAIL, subject: 'Re: Cleaning question' });
    // an email may name its own subject; no other channel has one
    at('09:06');
    recordInbound(db, { channel: 'email', address: EMAIL, body: 'And Saturday?', subject: 'Cleaning question', provider_message_id: '<r-mail-2@example.com>' });
    at('09:07');
    expect((await reply(mail.id, 'Saturday too.', { subject: 'Your cleaning' })).statusCode).toBe(200);
    expect(sent.at(-1)).toMatchObject({ channel: 'email', subject: 'Your cleaning' });
    expect((await reply(sms.id, 'hi', { subject: 'Nope' })).statusCode).toBe(400);
    // empty, blank and malformed
    for (const body of ['', '   ']) expect((await reply(sms.id, body)).statusCode, JSON.stringify(body)).toBe(400);
    expect((await call('POST', `/api/inbox/${sms.id}/reply`, cookie, { body: 'hi' })).statusCode).toBe(400); // no client_ref
    expect((await call('POST', `/api/inbox/${sms.id}/reply`, cookie, { body: 'hi', client_ref: 'has spaces' })).statusCode).toBe(400);
    expect((await call('POST', `/api/inbox/${sms.id}/reply`, cookie, { body: 'hi', client_ref: 'ok-ref', extra: 1 })).statusCode).toBe(400);
    // an operations item has no channel: 4096, and the gate answers that there is nobody to write to
    const ops = await reply(social.id, 'hello');
    expect(ops.statusCode).toBe(200);
    expect((ops.json() as { decision: GateDecision; entry: unknown }).decision).toMatchObject({ outcome: 'blocked', reason: 'invalid_address' });
    expect((ops.json() as { entry: unknown }).entry).toBeNull();
    // notes: 4000
    expect((await call('POST', `/api/inbox/${sms.id}/notes`, cookie, { body: x(4000) })).statusCode).toBe(200);
    expect((await call('POST', `/api/inbox/${sms.id}/notes`, cookie, { body: x(4001) })).statusCode).toBe(400);
    expect(sent.filter((s) => s.body.startsWith('xxxx') && s.body.length === 4000)).toEqual([]);
  });

  it('the actions answer the updated item, and a draft is settled once over HTTP', async () => {
    const { db, call, cookie, quill, sent } = await setup();
    createTeam(db, { key: 'front_desk', name: 'Front desk' });
    createLabel(db, { key: 'new_patient', name: 'New patient', color: 'blue' });
    mirror(db, [person({ id: 'pat_h1', first_name: 'Odalys', last_name: 'Fernsby', phone: PHONE })]);
    const c = patientWrites(db);
    const post = async <T>(path: string, body?: unknown): Promise<{ status: number; json: T }> => {
      const r = await call('POST', `/api/inbox/${c.id}/${path}`, cookie, body ?? {});
      return { status: r.statusCode, json: r.json() as T };
    };
    type Item = { item: InboxItem };
    expect((await post<Item>('assign', { staff_id: quill.id })).json.item.assignee?.id).toBe(quill.id);
    expect((await post<Item>('team', { team_key: 'front_desk' })).json.item.team).toEqual({ key: 'front_desk', name: 'Front desk' });
    expect((await post<Item>('labels', { add: ['new_patient'] })).json.item.labels.map((l) => l.key)).toEqual(['new_patient']);
    expect((await post<Item>('priority', { priority: 'high' })).json.item.priority).toBe('high');
    expect((await post<Item>('status', { status: 'snoozed', snoozed_until: '2026-11-11T16:00:00.000Z' })).json.item.status).toBe('snoozed');
    expect((await post<Item>('assistant', { mode: 'paused', minutes: 30 })).json.item.assistant).toBe('paused');
    expect((await post<Item>('patient', { patient_id: 'pat_h1' })).json.item.title).toBe('Odalys Fernsby');
    expect(getConversation(db, c.id)).toMatchObject({ patient_id: 'pat_h1', identity: 'verified' });
    const note = await post<{ entry: TimelineEntry }>('notes', { body: 'Prefers mornings.' });
    expect(note.json.entry).toMatchObject({ type: 'note', body: 'Prefers mornings.', author: { name: 'Quill Tester' } });
    expect(sent).toEqual([]);

    // refusals: their status and code, and never the value
    expect(await post('assign', { staff_id: 99999 })).toMatchObject({ status: 400, json: { error: 'unknown_staff' } });
    expect(await post('team', { team_key: 'no_such_team' })).toMatchObject({ status: 400, json: { error: 'unknown_team' } });
    expect(await post('labels', { add: ['Zelda_Probe_6025550199'] })).toMatchObject({ status: 400, json: { error: 'unknown_label' } });
    expect(await post('status', { status: 'snoozed', snoozed_until: '2026-11-09T16:00:00.000Z' })).toMatchObject({ status: 400, json: { error: 'invalid_snooze' } });
    expect(await post('status', { status: 'snoozed' })).toMatchObject({ status: 400, json: { error: 'invalid_snooze' } });
    expect(await post('assistant', { mode: 'paused', minutes: 0 })).toMatchObject({ status: 400, json: { error: 'invalid_request' } });
    expect(await post('patient', { patient_id: 'pat_nope' })).toMatchObject({ status: 404, json: { error: 'unknown_patient' } });
    expect(await post('priority', { priority: 'whenever' })).toMatchObject({ status: 400, json: { error: 'invalid_request', message: 'invalid: priority' } });

    // a draft: approve sends once; the second settle is a 409
    const draft = addDraft(db, c.id, 'Friday at 9?', { kind: 'assistant' });
    expect(await post('status', { status: 'resolved' })).toMatchObject({ status: 409, json: { error: 'pending_draft' } });
    at('09:05');
    const approved = await call('POST', `/api/inbox/${c.id}/drafts/${draft.id}/approve`, cookie, { body: 'Friday at 9:30 works.', client_ref: 'http-approve-1' });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({ decision: { outcome: 'sent' }, entry: { type: 'message', direction: 'out', body: 'Friday at 9:30 works.', author: { kind: 'staff', id: quill.id } } });
    expect(sent.map((s) => s.body)).toEqual(['Friday at 9:30 works.']);
    const again = await call('POST', `/api/inbox/${c.id}/drafts/${draft.id}/approve`, cookie, { client_ref: 'http-approve-2' });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'draft_settled' });
    expect((await call('POST', `/api/inbox/${c.id}/drafts/${draft.id}/discard`, cookie)).statusCode).toBe(409);
    expect(sent).toHaveLength(1);
    // a discard
    const draft2 = addDraft(db, c.id, 'Never mind.', { kind: 'assistant' });
    const discarded = await call('POST', `/api/inbox/${c.id}/drafts/${draft2.id}/discard`, cookie);
    expect(discarded.statusCode).toBe(200);
    expect(discarded.json()).toEqual({ ok: true });
    expect((await post<Item>('status', { status: 'resolved' })).json.item.status).toBe('resolved');
  });

  it('approving a draft with a client_ref a reply already used is a 400 that does not echo the key', async () => {
    const { db, call, cookie, sent } = await setup();
    const c = patientWrites(db);
    const key = 'reused-key-zq81';
    at('09:05');
    expect((await call('POST', `/api/inbox/${c.id}/reply`, cookie, { body: 'Reply words.', client_ref: key })).statusCode).toBe(200);
    const draft = addDraft(db, c.id, 'Draft words.', { kind: 'assistant' });

    const r = await call('POST', `/api/inbox/${c.id}/drafts/${draft.id}/approve`, cookie, { client_ref: key });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: 'invalid_request', message: 'invalid: client_ref' });
    expect(r.body).not.toContain(key);
    expect(sent.map((s) => s.body)).toEqual(['Reply words.']);
    expect(getMessage(db, draft.id)?.draft_state).toBe('pending');
  });

  it('a 404 does not echo the request', async () => {
    const { db, call, cookie, log } = await setup();
    const c = patientWrites(db);
    const draft = addDraft(db, c.id, 'Draft words.', { kind: 'assistant' });
    const sentinel = 'Zelda-Probe-6025550199'; // a path or a value that must not come back in an answer
    const secret = 'Quimby-note-6025550188'; // what a body carries: it must not reach the log either
    const missing: [('GET' | 'POST'), string, unknown?][] = [
      ['GET', '/api/inbox/99999'],
      [ 'GET', `/api/inbox/${sentinel}`],
      ['GET', '/api/inbox/0'],
      ['GET', '/api/inbox/-5'],
      ['POST', `/api/inbox/${sentinel}/notes`, { body: 'x' }],
      ['POST', '/api/inbox/99999/notes', { body: secret }],
      ['POST', '/api/inbox/99999/reply', { body: secret, client_ref: 'nf-1' }],
      ['POST', '/api/inbox/99999/assign', { staff_id: null }],
      ['POST', '/api/inbox/99999/team', { team_key: null }],
      ['POST', '/api/inbox/99999/labels', { add: [] }],
      ['POST', '/api/inbox/99999/priority', { priority: 'low' }],
      ['POST', '/api/inbox/99999/status', { status: 'open' }],
      ['POST', '/api/inbox/99999/assistant', { mode: 'on' }],
      ['POST', '/api/inbox/99999/patient', { patient_id: null }],
      ['POST', `/api/inbox/${c.id}/drafts/${sentinel}/approve`, { client_ref: 'nf-2' }],
      ['POST', `/api/inbox/${c.id}/drafts/99999/approve`, { client_ref: 'nf-3' }],
      ['POST', `/api/inbox/${c.id}/drafts/99999/discard`],
      ['POST', `/api/inbox/99999/drafts/${draft.id}/discard`],
    ];
    for (const [method, url, body] of missing) {
      const res = await call(method, url, cookie, body);
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expect(res.json(), `${method} ${url}`).toEqual({ error: 'not_found' });
      expect(res.body, `${method} ${url}`).not.toContain('99999');
      expect(res.body, `${method} ${url}`).not.toContain('Zelda');
    }
    // a 400 names the fields of the body, not what was sent, not even an unknown key
    const bad = await call('POST', `/api/inbox/${c.id}/notes`, cookie, { body: 'ok', [secret]: 1 });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'invalid_request', message: 'invalid: body' });
    expect(bad.body).not.toContain('Quimby');
    const badLabel = await call('POST', `/api/inbox/${c.id}/labels`, cookie, { add: [sentinel] });
    expect(badLabel.body).not.toContain('Zelda');
    expect((await call('POST', `/api/inbox/${c.id}/team`, cookie, { team_key: sentinel })).body).not.toContain('Zelda');
    expect((await call('POST', `/api/inbox/${c.id}/patient`, cookie, { patient_id: sentinel })).body).not.toContain('Zelda');
    // nor does the log
    expect(log.text()).not.toContain('Quimby');
    expect(log.text()).not.toContain('6025550188');
  });
});

// ───────────── starting a conversation, and who can be assigned ─────────────

describe('starting a conversation and the assignees', () => {
  type Started = { conversation_id: number; created: boolean };
  type Detail = { conversation: InboxItem & { patient_id: string | null; identity: string; address: string | null } };

  /** WhatsApp's channel integration, enabled, and the business session in the state given. */
  function whatsapp(db: TestApp['db'], status: 'linked' | 'unlinked'): void {
    const view = createIntegration(db, { kind: 'channel', provider: 'whatsapp_business', role: 'whatsapp', name: 'WhatsApp Business', config: {} });
    setEnabled(db, view.id, true);
    t!.deps.waSessions.views.set('business', { owner: 'business', status, qr_data_url: null, linked_number: status === 'linked' ? '+16025550100' : null });
  }

  it("starting a conversation opens or finds the patient's thread on that channel and links the patient", async () => {
    const { db, call, cookie, quill } = await setup();
    mirror(db, [
      person({ id: 'pat_s1', first_name: 'Ysolde', last_name: 'Varga', phone: '+16025550151', email: 'Ysolde.Varga@Example.com' }),
      // a household: two members share one mobile number
      person({ id: 'pat_s2', first_name: 'Tamsin', last_name: 'Orrell', phone: '+14805550152', household_id: 'hh_1' }),
      person({ id: 'pat_s3', first_name: 'Corin', last_name: 'Orrell', phone: '+14805550152', household_id: 'hh_1' }),
    ]);
    const start = async (patient_id: string, channel: string) => {
      const r = await call('POST', '/api/inbox/start', cookie, { patient_id, channel });
      return { status: r.statusCode, json: r.json() as Started };
    };
    const detail = async (id: number) => ((await call('GET', `/api/inbox/${id}`, cookie)).json() as Detail).conversation;

    // SMS to the mobile on file for this patient alone: a new thread, linked and verified
    const sms = await start('pat_s1', 'sms');
    expect(sms.status).toBe(200);
    expect(sms.json.created).toBe(true);
    expect(await detail(sms.json.conversation_id)).toMatchObject({ kind: 'patient', channel: 'sms', address: '+16025550151', patient_id: 'pat_s1', identity: 'verified', title: 'Ysolde Varga' });
    // a second start finds the same thread
    const again = await start('pat_s1', 'sms');
    expect(again).toEqual({ status: 200, json: { conversation_id: sms.json.conversation_id, created: false } });

    // email: the address lower-cased, linked but never verified
    const email = await start('pat_s1', 'email');
    expect(email.status).toBe(200);
    expect(email.json.created).toBe(true);
    expect(email.json.conversation_id).not.toBe(sms.json.conversation_id);
    expect(await detail(email.json.conversation_id)).toMatchObject({ channel: 'email', address: 'ysolde.varga@example.com', patient_id: 'pat_s1', identity: 'unverified' });

    // a shared number: one thread per number and channel, linked unverified to whoever staff started it for
    const first = await start('pat_s2', 'sms');
    expect(first.json.created).toBe(true);
    expect(await detail(first.json.conversation_id)).toMatchObject({ address: '+14805550152', patient_id: 'pat_s2', identity: 'unverified' });
    const second = await start('pat_s3', 'sms');
    expect(second).toEqual({ status: 200, json: { conversation_id: first.json.conversation_id, created: false } });
    expect(await detail(first.json.conversation_id)).toMatchObject({ patient_id: 'pat_s3', identity: 'unverified' });
    const links = db
      .prepare("SELECT actor_kind, actor_id, target_id, detail FROM audit_log WHERE action = 'conversation.link_patient' AND target_id = ? ORDER BY id")
      .all(String(first.json.conversation_id)) as { actor_kind: string; actor_id: number; target_id: string; detail: string }[];
    expect(links.map((l) => [l.actor_kind, l.actor_id, JSON.parse(l.detail)])).toEqual([
      ['staff', quill.id, { patient_id: 'pat_s2', previous_patient_id: null, identity: 'unverified' }],
      ['staff', quill.id, { patient_id: 'pat_s3', previous_patient_id: 'pat_s2', identity: 'unverified' }],
    ]);
    // nothing went out: the first message is staff's to write
    expect(db.prepare('SELECT COUNT(*) FROM conversation_messages').pluck().get()).toBe(0);
  });

  it('a patient without that address cannot be messaged on it', async () => {
    const { db, call, cookie } = await setup();
    mirror(db, [
      person({ id: 'pat_n1', first_name: 'Nell', last_name: 'Abara', phone: null, email: null }),
      person({ id: 'pat_n2', first_name: 'Ivo', last_name: 'Pratt', phone: '555', email: 'not an email' }),
      person({ id: 'pat_n3', first_name: 'Wren', last_name: 'Lisle', phone: '+16235550153', email: null }),
    ]);
    const start = async (patient_id: string, channel: string) => {
      const r = await call('POST', '/api/inbox/start', cookie, { patient_id, channel });
      return [r.statusCode, r.json()];
    };
    const written = () => ({
      conversations: db.prepare('SELECT * FROM conversations ORDER BY id').all(),
      events: db.prepare('SELECT * FROM conversation_events ORDER BY id').all(),
      audit: db.prepare("SELECT * FROM audit_log WHERE action LIKE 'conversation.%' ORDER BY id").all(),
    });
    const before = written();

    expect(await start('pat_n1', 'sms')).toEqual([409, { error: 'no_address' }]);
    expect(await start('pat_n1', 'email')).toEqual([409, { error: 'no_address' }]);
    // an address the channel cannot take is no address
    expect(await start('pat_n2', 'sms')).toEqual([409, { error: 'no_address' }]);
    expect(await start('pat_n2', 'email')).toEqual([409, { error: 'no_address' }]);
    // WhatsApp is not offered: no integration, then one whose business session is not linked
    expect(await start('pat_n3', 'whatsapp')).toEqual([409, { error: 'channel_unavailable' }]);
    whatsapp(db, 'unlinked');
    expect(await start('pat_n3', 'whatsapp')).toEqual([409, { error: 'channel_unavailable' }]);
    // a patient the mirror does not hold, and a body the route refuses
    expect(await start('pat_nope', 'sms')).toEqual([404, { error: 'unknown_patient' }]);
    expect(await start('pat_n3', 'voice')).toEqual([400, { error: 'invalid_request', message: 'invalid: channel' }]);
    expect(written()).toEqual(before);

    // once the session is linked, WhatsApp opens to the mobile on file
    t!.deps.waSessions.views.set('business', { owner: 'business', status: 'linked', qr_data_url: null, linked_number: '+16025550100' });
    const [status, json] = await start('pat_n3', 'whatsapp');
    expect(status).toBe(200);
    const id = (json as Started).conversation_id;
    expect(getConversation(db, id)).toMatchObject({ channel: 'whatsapp', address: '+16235550153', patient_id: 'pat_n3', identity: 'verified' });
  });

  it('starting is audited with the channel and never the address', async () => {
    const { db, call, cookie, owner, quill, log } = await setup();
    mirror(db, [person({ id: 'pat_a1', first_name: 'Ottoline', last_name: 'Brack', phone: '+15205550154', email: 'ottoline.brack@example.com' })]);
    const starts = () => db.prepare("SELECT actor_kind, actor_id, target_kind, target_id, detail FROM audit_log WHERE action = 'conversation.start' ORDER BY id").all();

    // the owner starts nothing
    expect([(await call('POST', '/api/inbox/start', owner, { patient_id: 'pat_a1', channel: 'sms' })).statusCode]).toEqual([403]);
    expect(db.prepare('SELECT COUNT(*) FROM conversations').pluck().get()).toBe(0);
    expect(starts()).toEqual([]);

    for (const channel of ['sms', 'email', 'sms']) {
      expect((await call('POST', '/api/inbox/start', cookie, { patient_id: 'pat_a1', channel })).statusCode, channel).toBe(200);
    }
    const row = (channel: string) => ({ actor_kind: 'staff', actor_id: quill.id, target_kind: 'patient', target_id: 'pat_a1', detail: JSON.stringify({ channel }) });
    expect(starts()).toEqual([row('sms'), row('email'), row('sms')]);
    // a refused start is not audited
    expect((await call('POST', '/api/inbox/start', cookie, { patient_id: 'pat_a1', channel: 'whatsapp' })).statusCode).toBe(409);
    expect(starts()).toHaveLength(3);
    // no address and no name anywhere in the audit or the log
    const audit = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
    for (const text of [audit, log.text()]) {
      for (const secret of ['5205550154', '555-0154', 'ottoline', 'Ottoline', 'Brack']) expect(text).not.toContain(secret);
    }
  });

  it('assignees are the active staff, for any signed-in user', async () => {
    const { db, call, cookie, owner, quill, brio } = await setup();
    const admin = seedAgent(db, { first_name: 'Aldous', last_name: 'Fenwick', role: 'admin', title: 'Office manager', email: 'aldous.fenwick@example.com', whatsapp: '+16025550155' });
    seedAgent(db, { first_name: 'Dorian', last_name: 'Kell', role: 'staff', active: false, title: 'Hygienist' });
    const adminCookie = authCookie(t!.app, db, { kind: 'staff', staff_id: admin.id, role: 'admin' });
    const expected = [
      { id: admin.id, name: 'Aldous Fenwick', title: 'Office manager' },
      { id: brio.id, name: 'Brio Tester', title: null },
      { id: quill.id, name: 'Quill Tester', title: null },
    ];
    for (const who of [cookie, adminCookie, owner]) {
      const res = await call('GET', '/api/inbox/assignees', who);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ staff: expected });
    }
    // nothing about how to reach them, nor their role
    const body = (await call('GET', '/api/inbox/assignees', cookie)).body;
    for (const secret of ['example.com', '6025550155', 'admin', 'Dorian']) expect(body).not.toContain(secret);
    expect((await call('GET', '/api/inbox/assignees')).statusCode).toBe(401);
  });
});

// ───────────── fixtures for the mirror ─────────────

let personSeq = 0;
function person(over: Partial<Patient> = {}): Patient {
  personSeq += 1;
  return {
    id: `pat_q${String(personSeq).padStart(4, '0')}`,
    first_name: `First${personSeq}`,
    last_name: `Last${personSeq}`,
    date_of_birth: '1980-01-02',
    phone: null,
    email: null,
    household_id: null,
    preferred_channel: 'sms',
    preferred_language: 'en',
    contact_prefs: { sms: true, email: true, phone: true },
    insurance: null,
    recall_type: null,
    recall_due: null,
    last_visit: null,
    medical_alert: false,
    status: 'active',
    created_at: '2019-01-01T17:00:00.000Z',
    updated_at: '2019-01-01T17:00:00.000Z',
    ...over,
  };
}

function mirror(db: TestApp['db'], patients: Patient[]): void {
  applyFull(db, { head: 1, providers: [], patients, appointments: [], plans: [], balances: [], range: { from: '2020-01-01', to: '2030-01-01' } });
}
