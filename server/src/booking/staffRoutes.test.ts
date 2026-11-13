import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, seedAgent, type TestApp } from '../../test/helpers.js';
import type { ChatTrigger, SiteForm, SubmissionView } from '../contracts.js';
import { recordInbound } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { setClockForTests } from '../lib/clock.js';
import { getSchedulingRules, saveSchedulingRules } from '../scheduling/rules.js';
import { seedForms } from '../forms/seed.js';
import { seedSite } from '../site/seed.js';
import { pageByKey } from '../site/store.js';

const APP = 'prima.example.test';
const SITE = 'site.prima.example.test';
const T0 = Date.parse('2026-11-10T10:00:00-07:00');

let t: TestApp | null = null;
afterEach(async () => {
  setClockForTests(null);
  await t?.cleanup();
  t = null;
});

async function rig(): Promise<{ a: TestApp; admin: string; staff: string; adminId: number }> {
  setClockForTests(() => T0);
  t = await buildTestApp();
  seedSite(t.db);
  createTeam(t.db, { key: 'front_office', name: 'Front Office' });
  createTeam(t.db, { key: 'billing', name: 'Billing' });
  seedForms(t.db);
  const admin = seedAgent(t.db, { role: 'admin', first_name: 'Ottoline', last_name: 'Vasquez', email: 'ottoline.vasquez@example.com' });
  const staff = seedAgent(t.db, { role: 'staff', first_name: 'Perrin', last_name: 'Holloway', email: 'perrin.holloway@example.com' });
  return {
    a: t,
    adminId: admin.id,
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
}
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const call = (a: TestApp, method: Method, url: string, cookie: string | null, payload?: unknown, host = APP) =>
  a.app.inject({ method, url, headers: { host, ...(cookie ? { cookie } : {}) }, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
const audit = (a: TestApp) =>
  a.db.prepare("SELECT action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'form.%' OR action LIKE 'chat_trigger.%' ORDER BY id").all() as {
    action: string;
    target_kind: string | null;
    target_id: string | null;
    detail: string;
  }[];

const CONTACT_INPUT = {
  key: 'callback',
  name: 'Call me back',
  fields: [
    { field: 'first_name', required: true },
    { field: 'phone', required: true },
  ],
  team_key: 'front_office',
  reply: 'assistant',
  first_text: 'Hi {first_name}, {practice} here. When is a good time to call? Reply STOP to opt out.',
};

describe('the booking staff API', () => {
  it('forms: anyone signed in reads them and the submissions; only admins write, each write audited', async () => {
    const { a, admin, staff } = await rig();
    expect((await call(a, 'GET', '/api/forms', null)).statusCode).toBe(401);
    expect((await call(a, 'GET', '/api/forms', staff, undefined, SITE)).statusCode).toBe(404);
    const listed = await call(a, 'GET', '/api/forms', staff);
    expect(listed.statusCode).toBe(200);
    expect(listed.json<{ forms: SiteForm[] }>().forms.map((f) => [f.key, f.team.name, f.enabled])).toEqual([
      ['new-patient', 'Front Office', true],
      ['contact', 'Front Office', true],
      ['invisalign', 'Front Office', true],
      ['insurance-check', 'Billing', true],
      ['records-request', 'Front Office', true],
    ]);

    expect((await call(a, 'POST', '/api/forms', staff, CONTACT_INPUT)).statusCode).toBe(403);
    const made = await call(a, 'POST', '/api/forms', admin, CONTACT_INPUT);
    expect(made.statusCode).toBe(200);
    const form = made.json<{ form: SiteForm }>().form;
    expect(form).toMatchObject({ key: 'callback', team: { key: 'front_office', name: 'Front Office' }, reply: 'assistant', enabled: true, submissions_30d: 0 });

    const priced = await call(a, 'POST', '/api/forms', admin, { ...CONTACT_INPUT, key: 'promo', first_text: 'Hi {first_name}! Whitening is $99 this week. Reply STOP to opt out.' });
    expect([priced.statusCode, priced.json()]).toEqual([422, { error: 'guardrail', message: 'amount' }]);
    expect((await call(a, 'POST', '/api/forms', admin, { ...CONTACT_INPUT, key: 'nostop', first_text: 'Hi {first_name}.' })).json()).toEqual({ error: 'invalid', message: 'first_text' });
    expect((await call(a, 'POST', '/api/forms', admin, { ...CONTACT_INPUT, key: 'x', team_key: 'nobody' })).json()).toEqual({ error: 'unknown_team' });
    expect((await call(a, 'POST', '/api/forms', admin, CONTACT_INPUT)).statusCode).toBe(409);

    const { key: _key, ...edit } = CONTACT_INPUT;
    const edited = await call(a, 'PUT', `/api/forms/${form.id}`, admin, { ...edit, name: 'Call me', team_key: 'billing' });
    expect([edited.statusCode, edited.json<{ form: SiteForm }>().form.team.key]).toEqual([200, 'billing']);
    expect((await call(a, 'PUT', `/api/forms/${form.id}`, admin, CONTACT_INPUT)).statusCode).toBe(400);
    expect((await call(a, 'PUT', '/api/forms/9999', admin, edit)).statusCode).toBe(404);
    expect((await call(a, 'PUT', `/api/forms/${form.id}`, staff, edit)).statusCode).toBe(403);
    const off = await call(a, 'POST', `/api/forms/${form.id}/status`, admin, { enabled: false });
    expect(off.json<{ form: SiteForm }>().form.enabled).toBe(false);
    expect((await call(a, 'POST', `/api/forms/${form.id}/status`, admin, { enabled: true })).statusCode).toBe(200);
    expect((await call(a, 'POST', `/api/forms/${form.id}/status`, staff, { enabled: false })).statusCode).toBe(403);
    // Five seeded, one made: four more fill the ten, and the eleventh is refused.
    for (let i = 0; i < 4; i++) expect((await call(a, 'POST', '/api/forms', admin, { ...CONTACT_INPUT, key: `extra-${i}` })).statusCode).toBe(200);
    expect((await call(a, 'POST', '/api/forms', admin, { ...CONTACT_INPUT, key: 'eleventh' })).json()).toEqual({ error: 'limit' });

    const id = String(form.id);
    expect(audit(a).slice(0, 4)).toEqual([
      { action: 'form.create', target_kind: 'form', target_id: id, detail: '{"key":"callback"}' },
      { action: 'form.update', target_kind: 'form', target_id: id, detail: '{"fields":"name,team_key"}' },
      { action: 'form.disable', target_kind: 'form', target_id: id, detail: '{}' },
      { action: 'form.enable', target_kind: 'form', target_id: id, detail: '{}' },
    ]);

    // Submissions: newest first, by display name only.
    const conv = recordInbound(a.db, { channel: 'sms', address: '+16025550161', body: 'Hi' }).conversation.id;
    a.db
      .prepare("INSERT INTO form_submissions (form_id, conversation_id, display_name, status, created_at) VALUES (?, ?, 'Maria G.', 'texted', ?)")
      .run(form.id, conv, new Date(T0 - 60_000).toISOString());
    const subs = await call(a, 'GET', '/api/forms/submissions', staff);
    expect(subs.json<{ submissions: SubmissionView[] }>().submissions).toEqual([
      { id: expect.any(Number), form: 'Call me', display_name: 'Maria G.', at: new Date(T0 - 60_000).toISOString(), status: 'texted', team: 'Billing', conversation_id: conv },
    ]);
    expect((await call(a, 'GET', '/api/forms/submissions', null)).statusCode).toBe(401);
  });

  it('chat triggers: read by anyone signed in, written by admins, a price refused, each write audited', async () => {
    const { a, admin, staff } = await rig();
    const page = pageByKey(a.db, 'new_patients')!;
    const input = { name: 'New patients nudge', page_id: page.id, message: 'Questions about your first visit? Ask us here.', delay_seconds: 20, hours: 'any', enabled: true };
    expect((await call(a, 'GET', '/api/chat-triggers', null)).statusCode).toBe(401);
    expect((await call(a, 'POST', '/api/chat-triggers', staff, input)).statusCode).toBe(403);
    const made = await call(a, 'POST', '/api/chat-triggers', admin, input);
    expect(made.statusCode).toBe(200);
    const trigger = made.json<{ trigger: ChatTrigger }>().trigger;
    expect(trigger).toMatchObject({ name: 'New patients nudge', page: { id: page.id, path: '/new-patients' }, delay_seconds: 20, enabled: true, started_month: 0, booked_month: 0 });

    const priced = await call(a, 'POST', '/api/chat-triggers', admin, { ...input, message: 'Cleanings from $79 this month!' });
    expect([priced.statusCode, priced.json()]).toEqual([422, { error: 'guardrail', message: 'amount' }]);
    expect((await call(a, 'GET', '/api/chat-triggers', staff)).json<{ triggers: ChatTrigger[] }>().triggers).toHaveLength(1);
    expect((await call(a, 'POST', '/api/chat-triggers', admin, { ...input, page_id: 9999 })).json()).toEqual({ error: 'unknown_page' });
    expect((await call(a, 'POST', '/api/chat-triggers', admin, { ...input, delay_seconds: 121 })).statusCode).toBe(400);

    const edited = await call(a, 'PUT', `/api/chat-triggers/${trigger.id}`, admin, { ...input, page_id: null, delay_seconds: 30 });
    expect([edited.statusCode, edited.json<{ trigger: ChatTrigger }>().trigger.page]).toEqual([200, null]);
    expect((await call(a, 'PUT', `/api/chat-triggers/${trigger.id}`, admin, { ...input, message: 'Our whitening is $99.' })).statusCode).toBe(422);
    expect((await call(a, 'PUT', `/api/chat-triggers/${trigger.id}`, staff, input)).statusCode).toBe(403);
    const off = await call(a, 'POST', `/api/chat-triggers/${trigger.id}/status`, admin, { enabled: false });
    expect(off.json<{ trigger: ChatTrigger }>().trigger.enabled).toBe(false);
    expect((await call(a, 'DELETE', `/api/chat-triggers/${trigger.id}`, staff)).statusCode).toBe(403);
    expect((await call(a, 'DELETE', `/api/chat-triggers/${trigger.id}`, admin)).json()).toEqual({ ok: true });
    expect((await call(a, 'DELETE', `/api/chat-triggers/${trigger.id}`, admin)).statusCode).toBe(404);
    expect((await call(a, 'POST', `/api/chat-triggers/${trigger.id}/status`, admin, { enabled: true })).statusCode).toBe(404);

    const id = String(trigger.id);
    expect(audit(a)).toEqual([
      { action: 'chat_trigger.create', target_kind: 'chat_trigger', target_id: id, detail: '{}' },
      { action: 'chat_trigger.update', target_kind: 'chat_trigger', target_id: id, detail: '{"fields":"page_id,delay_seconds"}' },
      { action: 'chat_trigger.status', target_kind: 'chat_trigger', target_id: id, detail: '{"enabled":false}' },
      { action: 'chat_trigger.delete', target_kind: 'chat_trigger', target_id: id, detail: '{}' },
    ]);
  });

  it('settings list the online types first, with their notes, the snippet and 30 days of holds', async () => {
    const { a, staff } = await rig();
    const rules = getSchedulingRules(a.db);
    saveSchedulingRules(a.db, { ...rules, types: rules.types.map((x) => ({ ...x, self_bookable: x.type === 'prophy' })) });
    const res = await call(a, 'GET', '/api/booking/settings', staff);
    expect(res.statusCode).toBe(200);
    const body = res.json<{ types: { type: string; self_bookable: boolean; bookable_online: boolean; note: string | null }[]; embed_snippet: string; holds_30d: unknown }>();
    expect(body.types.slice(0, 4).map((x) => [x.type, x.self_bookable, x.bookable_online, x.note])).toEqual([
      ['prophy', true, true, null],
      ['new_patient_exam', false, true, null],
      ['emergency', false, true, 'From the emergency reserve, released as your schedule sets'],
      ['consult', false, true, null],
    ].sort((p, q) => rules.types.findIndex((r) => r.type === p[0]) - rules.types.findIndex((r) => r.type === q[0])));
    expect(body.types.slice(4).every((x) => !x.bookable_online && !x.self_bookable && x.note === 'Needs a treatment plan first')).toBe(true);
    expect(body.embed_snippet).toBe(`<script src="https://${SITE}/embed.js" defer></script>`);
    expect(body.holds_30d).toEqual({ booked: 0, expired: 0 });
    expect((await call(a, 'GET', '/api/booking/settings', null)).statusCode).toBe(401);
  });
});
