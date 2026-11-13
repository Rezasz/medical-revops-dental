import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, captureLogger, testEnv, tmpDb, type TestApp, type TmpDb } from '../../test/helpers.js';
import type { ChannelRegistry } from '../channels/registry.js';
import type { ChannelProvider } from '../channels/types.js';
import { listEvents, listMessages } from '../conversations/core.js';
import { createTeam } from '../conversations/teams.js';
import { realNowMs, setClockForTests } from '../lib/clock.js';
import { seedSite } from '../site/seed.js';
import { pageByKey } from '../site/store.js';
import { createForm, formByKey } from './store.js';
import { issueFormToken, sweepForms, takeSubmission } from './submit.js';

const SITE = 'site.prima.example.test';
const AFTER_HOURS = Date.parse('2026-11-10T19:00:00-07:00'); // a Tuesday, closed: only a web request may text now
const MINUTE = 60_000;
const FIRST = 'Hi {first_name}, thanks for contacting {practice}! What can we help with? Reply STOP to opt out.';

let clockMs = AFTER_HOURS;
let t: TestApp | null = null;
let tmp: TmpDb | null = null;
afterEach(async () => {
  setClockForTests(null);
  await t?.cleanup();
  t = null;
  tmp?.cleanup();
  tmp = null;
});

interface Rig {
  t: TestApp;
  sent: { to: string; body: string }[];
}

function forms(db: TestApp['db']): void {
  createTeam(db, { key: 'front_office', name: 'Front Office' });
  createTeam(db, { key: 'billing', name: 'Billing' });
  const contact = createForm(
    db,
    {
      key: 'contact',
      name: 'Contact us',
      fields: [
        { field: 'first_name', required: true },
        { field: 'last_name', required: false },
        { field: 'phone', required: false },
        { field: 'email', required: false },
        { field: 'message', required: false },
      ],
      team_key: 'front_office',
      reply: 'assistant',
      first_text: FIRST,
    },
    null,
  );
  const insurance = createForm(
    db,
    {
      key: 'insurance-check',
      name: 'Insurance check',
      fields: [
        { field: 'first_name', required: true },
        { field: 'phone', required: true },
        { field: 'insurance_carrier', required: true },
      ],
      team_key: 'billing',
      reply: 'team',
      first_text: 'Hi {first_name}, our billing team will check your plan. Reply STOP to opt out.',
    },
    null,
  );
  if (!contact.ok || !insurance.ok) throw new Error('forms not made');
}

async function rig(o: { log?: ReturnType<typeof captureLogger> } = {}): Promise<Rig> {
  clockMs = AFTER_HOURS;
  setClockForTests(() => clockMs);
  const app = await buildTestApp(o.log ? { log: o.log.log } : {});
  t = app;
  seedSite(app.db);
  forms(app.db);
  const sent: Rig['sent'] = [];
  const inner: ChannelRegistry = app.deps.channels;
  const sms: ChannelProvider = {
    channel: 'sms',
    integrationId: 0,
    from: '+16025550100',
    async send(to, content) {
      sent.push({ to, body: content.body });
      return { provider_message_id: `sms_${sent.length}` };
    },
  };
  app.deps.channels = { forChannel: (c) => (c === 'sms' ? sms : inner.forChannel(c)), reload: () => inner.reload(), webhookSecret: (c) => inner.webhookSecret(c) };
  return { t: app, sent };
}

/** A token issued 5 s ago, as a page that was read first would hold it. */
const token = (r: Rig, key: string): string => issueFormToken(r.t.deps.env, key, realNowMs() - 5_000);
const submit = (r: Rig, key: string, body: Record<string, unknown>, ip = '203.0.113.30') =>
  r.t.app.inject({ method: 'POST', url: `/api/public/forms/${key}`, headers: { host: SITE }, remoteAddress: ip, payload: { form_token: token(r, key), ...body } });
const MARIA = { first_name: 'Maria', last_name: 'Garcia', phone: '(602) 555-0142', consent: true };
const convOf = (r: Rig, address: string) => r.t.db.prepare('SELECT id, channel, team_id, assistant FROM conversations WHERE address = ?').all(address) as { id: number; channel: string; team_id: number | null; assistant: string }[];
const teamKey = (r: Rig, id: number | null) => (id === null ? null : (r.t.db.prepare('SELECT key FROM teams WHERE id = ?').pluck().get(id) as string));
const submissions = (r: Rig) => r.t.db.prepare('SELECT display_name, status, conversation_id, page_id FROM form_submissions ORDER BY id').all() as Record<string, unknown>[];
const idle = async (r: Rig) => {
  // The first send runs without waiting; the sweep waits for it, or sends what is still pending.
  await sweepForms(r.t.deps, new Date(clockMs));
};

describe('form submissions', () => {
  it('a submission opens a conversation, notes it, routes the team and texts within the sweep', async () => {
    const r = await rig();
    const res = await submit(r, 'contact', { ...MARIA, message: 'Do you see children?', page: 'new_patients' });
    expect(res.statusCode).toBe(200);
    expect([res.headers['cache-control'], res.json()]).toEqual(['no-store', { ok: true }]);
    const [conv] = convOf(r, '+16025550142');
    expect(conv).toMatchObject({ channel: 'sms', assistant: 'on' });
    expect(teamKey(r, conv!.team_id)).toBe('front_office');
    const notes = listMessages(r.t.db, conv!.id).filter((m) => m.kind === 'note').map((m) => m.body);
    expect(notes).toEqual(['Website form · Contact us\nFirst name: Maria\nLast name: Garcia\nMobile phone: (602) 555-0142\nMessage: Do you see children?']);
    expect(listEvents(r.t.db, conv!.id).filter((e) => e.type === 'lead_received').map((e) => e.detail)).toEqual([{ source: 'form', form: 'contact' }]);
    expect(r.t.db.prepare("SELECT kind, state FROM web_requests WHERE conversation_id = ?").all(conv!.id)).toHaveLength(1);
    const page = pageByKey(r.t.db, 'new_patients')!.id;
    expect(r.t.db.prepare('SELECT forms FROM site_daily WHERE page_id = ?').pluck().get(page)).toBe(1);

    await idle(r);
    expect(submissions(r)).toEqual([{ display_name: 'Maria G.', status: 'texted', conversation_id: conv!.id, page_id: page }]);
    // After hours, as a reply to the person's own request: one text, the form's first text filled in.
    expect(r.sent).toEqual([{ to: '+16025550142', body: 'Hi Maria, thanks for contacting Atlantic Dental! What can we help with? Reply STOP to opt out.' }]);

    // A submission still pending is sent by the sweep; one whose request is past 10 minutes fails, and sends nothing.
    const form = formByKey(r.t.db, 'contact')!;
    takeSubmission(r.t.deps, form, { first_name: 'Ines', phone: '+16025550143' }, { ip: '203.0.113.31', page_id: null });
    clockMs += 9 * MINUTE;
    await sweepForms(r.t.deps, new Date(clockMs));
    takeSubmission(r.t.deps, form, { first_name: 'Rafe', phone: '+16025550144' }, { ip: '203.0.113.32', page_id: null });
    clockMs += 10 * MINUTE + 1_000;
    await sweepForms(r.t.deps, new Date(clockMs));
    expect(submissions(r).map((s) => [s.display_name, s.status])).toEqual([
      ['Maria G.', 'texted'],
      ['Ines', 'texted'],
      ['Rafe', 'failed'],
    ]);
    expect(r.sent.map((s) => s.to)).toEqual(['+16025550142', '+16025550143']);
  });

  it('a team form acknowledges and turns the assistant off', async () => {
    const r = await rig();
    const res = await submit(r, 'insurance-check', { first_name: 'Maria', phone: '6025550145', insurance_carrier: 'Delta Dental PPO', consent: true });
    expect(res.statusCode).toBe(200);
    await idle(r);
    const [conv] = convOf(r, '+16025550145');
    expect(conv?.assistant).toBe('off');
    expect(teamKey(r, conv!.team_id)).toBe('billing');
    expect(submissions(r).map((s) => s.status)).toEqual(['with_team']);
    expect(r.sent).toEqual([{ to: '+16025550145', body: 'Thanks, Maria — our Billing team will text you back during office hours. Reply STOP to opt out.' }]);
  });

  it('fields outside the form are dropped, a phone without consent is refused', async () => {
    const r = await rig();
    const noConsent = await submit(r, 'contact', { first_name: 'Maria', phone: '6025550146' });
    expect(noConsent.statusCode).toBe(400);
    expect(noConsent.json<{ error: string }>().error).toBe('consent_required');
    expect(convOf(r, '+16025550146')).toEqual([]);
    expect(submissions(r)).toEqual([]);

    const res = await submit(r, 'contact', { ...MARIA, phone: '6025550147', insurance_carrier: 'Delta Dental PPO', new_patient: 'yes', preferred_time: 'morning' });
    expect(res.statusCode).toBe(200);
    const [conv] = convOf(r, '+16025550147');
    const note = listMessages(r.t.db, conv!.id).find((m) => m.kind === 'note')?.body ?? '';
    expect(note).toBe('Website form · Contact us\nFirst name: Maria\nLast name: Garcia\nMobile phone: (602) 555-0147');
    // A field no form asks for is dropped by the body's own shape; a bad value names its field only.
    expect((await submit(r, 'contact', { ...MARIA, phone: '6025550151', date_of_birth: '1990-01-01' })).statusCode).toBe(200);
    const [other] = convOf(r, '+16025550151');
    expect(listMessages(r.t.db, other!.id).find((m) => m.kind === 'note')?.body).not.toMatch(/1990|birth/i);
    const bad = await submit(r, 'contact', { ...MARIA, last_name: '<script>' });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'invalid', message: 'last_name' }]);
  });

  it('two submissions at once from one number make one conversation', async () => {
    clockMs = AFTER_HOURS;
    setClockForTests(() => clockMs);
    tmp = tmpDb();
    seedSite(tmp.db);
    forms(tmp.db);
    const env = testEnv();
    for (let round = 0; round < 3; round++) {
      const phone = `+1602555015${round}`;
      const results = await race(tmp.file, env, clockMs, `203.0.113.${70 + round}`, [
        { first_name: 'Maria', phone },
        { first_name: 'Maria', phone, message: 'Second try' },
      ]);
      expect(results).toEqual([
        { ok: true, error: null },
        { ok: true, error: null },
      ]);
      const ids = tmp.db.prepare('SELECT id FROM conversations WHERE address = ?').pluck().all(phone) as number[];
      expect(ids).toHaveLength(1);
      expect(tmp.db.prepare('SELECT count(*) FROM form_submissions WHERE conversation_id = ?').pluck().get(ids[0])).toBe(2);
      expect(tmp.db.prepare("SELECT count(*) FROM conversation_events WHERE conversation_id = ? AND type = 'lead_received'").pluck().get(ids[0])).toBe(2);
    }
  });

  it('the form text is in the note only, never in logs', async () => {
    const log = captureLogger();
    const r = await rig({ log });
    const res = await submit(r, 'contact', { first_name: 'Zyloquent', last_name: 'Marrowby', phone: '(480) 555-0148', email: 'quorbel.unique@example.com', message: 'Secretive phrase about my molar', consent: true }, '198.51.100.77');
    expect(res.statusCode).toBe(200);
    await idle(r);
    // A refused one logs too: its code and field keys only.
    await submit(r, 'contact', { first_name: 'Zyloquent', phone: '(480) 555-0148', last_name: 'Bad<Name' });
    const [conv] = convOf(r, '+14805550148');
    expect(listMessages(r.t.db, conv!.id).find((m) => m.kind === 'note')?.body).toContain('Secretive phrase about my molar');
    const text = log.text();
    expect(text).toContain('form submission');
    for (const secret of ['Zyloquent', 'Marrowby', '5550148', '555-0148', 'quorbel', 'Secretive phrase', 'molar', '198.51.100.77', 'Bad<Name']) expect(text, secret).not.toContain(secret);
  });

  it('a young or foreign token, a filled honeypot or a switched-off form is refused, and the limits answer 429', async () => {
    const r = await rig();
    const young = await r.t.app.inject({
      method: 'POST',
      url: '/api/public/forms/contact',
      headers: { host: SITE },
      remoteAddress: '203.0.113.40',
      payload: { form_token: issueFormToken(r.t.deps.env, 'contact', realNowMs()), ...MARIA },
    });
    expect(young.statusCode).toBe(410);
    expect(young.json<{ error: string }>().error).toBe('form_expired');
    const foreign = await r.t.app.inject({
      method: 'POST',
      url: '/api/public/forms/contact',
      headers: { host: SITE },
      remoteAddress: '203.0.113.40',
      payload: { form_token: issueFormToken(r.t.deps.env, 'insurance-check', realNowMs() - 5_000), ...MARIA },
    });
    expect(foreign.statusCode).toBe(410);
    expect((await submit(r, 'contact', { ...MARIA, website: 'http://spam.example' })).statusCode).toBe(400);
    r.t.db.prepare("UPDATE site_forms SET enabled = 0 WHERE key = 'insurance-check'").run();
    expect((await submit(r, 'insurance-check', { first_name: 'Maria', phone: '6025550149', insurance_carrier: 'Delta', consent: true })).statusCode).toBe(404);
    expect((await r.t.app.inject({ method: 'GET', url: '/api/public/forms/insurance-check', headers: { host: SITE } })).statusCode).toBe(404);
    expect(submissions(r)).toEqual([]);

    // Per number or email: 3 a practice day.
    for (let i = 0; i < 3; i++) expect((await submit(r, 'contact', { ...MARIA, phone: '6025550160' }, `203.0.113.${50 + i}`)).statusCode).toBe(200);
    const busy = await submit(r, 'contact', { ...MARIA, phone: '6025550160' }, '203.0.113.60');
    expect([busy.statusCode, busy.json()]).toEqual([429, { error: 'busy', message: 'Too many requests — please call (602) 555-0100.' }]);
    // Per IP: 5 an hour.
    for (let i = 0; i < 5; i++) expect((await submit(r, 'contact', { ...MARIA, phone: `60255501${70 + i}` }, '203.0.113.99')).statusCode).toBe(200);
    expect((await submit(r, 'contact', { ...MARIA, phone: '6025550180' }, '203.0.113.99')).statusCode).toBe(429);
    expect(submissions(r)).toHaveLength(8);
    // The page's GET hands out the form, a token and the consent line; only on the site host.
    const got = await r.t.app.inject({ method: 'GET', url: '/api/public/forms/contact', headers: { host: SITE } });
    expect(got.json()).toMatchObject({ name: 'Contact us', consent_text: 'I agree to texts from Atlantic Dental about my request. Msg & data rates may apply. Reply STOP to opt out.' });
    expect(got.headers['cache-control']).toBe('no-store');
    expect((await r.t.app.inject({ method: 'GET', url: '/api/public/forms/contact', headers: { host: 'prima.example.test' } })).statusCode).toBe(404);
  });
});

/** Two submissions in two threads on one database file, released in the same instant (as site/chat.test.ts races). */
async function race(file: string, env: ReturnType<typeof testEnv>, clock: number, ip: string, values: object[]): Promise<{ ok: boolean; error: string | null }[]> {
  const start = new Int32Array(new SharedArrayBuffer(4));
  const workers = values.map(
    (v) =>
      new Worker(new URL('./race.worker.mjs', import.meta.url), {
        execArgv: ['--experimental-transform-types', '--no-warnings'],
        workerData: { file, clock, start: start.buffer, env, key: 'contact', values: v, ip },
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
