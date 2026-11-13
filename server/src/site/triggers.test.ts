import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildTestApp, type TestApp } from '../../test/helpers.js';
import { addEvent, recordInbound } from '../conversations/core.js';
import { setClockForTests } from '../lib/clock.js';
import { seedSite } from './seed.js';
import { pageByKey } from './store.js';
import { createTrigger, deleteTrigger, listTriggers, setTriggerStatus, triggerFor, updateTrigger } from './triggers.js';

const SITE = 'site.prima.example.test';
const ORIGIN = `https://${SITE}`;
const OPEN = Date.parse('2026-11-10T10:00:00-07:00'); // a Tuesday, open 07:30–16:30
const CLOSED = Date.parse('2026-11-10T19:00:00-07:00');

let clockMs = OPEN;
let t: TestApp | null = null;
afterEach(async () => {
  setClockForTests(null);
  await t?.cleanup();
  t = null;
});

async function app(): Promise<TestApp> {
  clockMs = OPEN;
  setClockForTests(() => clockMs);
  t = await buildTestApp();
  seedSite(t.db);
  t.deps.channels.reload();
  return t;
}

const input = (o: Partial<{ name: string; page_id: number | null; message: string; delay_seconds: number; hours: 'any' | 'office'; enabled: boolean }> = {}) => ({
  name: 'Welcome',
  page_id: null,
  message: 'Questions about a first visit? Ask us here.',
  delay_seconds: 8,
  hours: 'any' as const,
  enabled: true,
  ...o,
});
function made(a: TestApp, o: Parameters<typeof input>[0]): number {
  const r = createTrigger(a.db, input(o), null);
  if (!r.ok) throw new Error(`trigger refused: ${r.code}`);
  return r.trigger.id;
}
const pageId = (a: TestApp, key: string): number => pageByKey(a.db, key)!.id;

const chat = (a: TestApp, body: Record<string, unknown>) =>
  a.app.inject({
    method: 'POST',
    url: '/api/public/chat/messages',
    headers: { host: SITE, origin: ORIGIN, 'user-agent': 'Mozilla/5.0 (Macintosh)' },
    remoteAddress: '203.0.113.9',
    payload: { client_id: randomUUID(), text: 'Hi there', page: 'home', ...body },
  });
const startedTrigger = (a: TestApp): (number | null)[] =>
  (a.db.prepare("SELECT detail FROM conversation_events WHERE type = 'chat_started' ORDER BY id").pluck().all() as string[]).map((d) => (JSON.parse(d) as { trigger: number | null }).trigger);

describe('live-chat triggers', () => {
  it("a page's trigger beats an every-page one; office-only is null after hours", async () => {
    const a = await app();
    const home = pageId(a, 'home');
    const everyPage = made(a, { name: 'Every page', message: 'Need help? Ask us.', hours: 'office' });
    const off = made(a, { name: 'Switched off', page_id: home, message: 'Not shown.', enabled: false });
    const own = made(a, { name: 'Home', page_id: home, message: 'Book a cleaning in a minute.', delay_seconds: 12, hours: 'office' });
    const later = made(a, { name: 'Home later', page_id: home, message: 'A second home trigger.', hours: 'office' });
    expect(everyPage < off && off < own && own < later).toBe(true);

    // Open: the page's own, lowest id first, before the every-page one; the disabled one never shows.
    expect(triggerFor(a.db, home, new Date(OPEN))).toEqual({ id: own, message: 'Book a cleaning in a minute.', delay_s: 12 });
    expect(triggerFor(a.db, pageId(a, 'team'), new Date(OPEN))).toEqual({ id: everyPage, message: 'Need help? Ask us.', delay_s: 8 });
    // The embed (no page of ours) gets the every-page one.
    expect(triggerFor(a.db, null, new Date(OPEN))?.id).toBe(everyPage);
    // After hours every one of them is office-only: none.
    expect(triggerFor(a.db, home, new Date(CLOSED))).toBeNull();
    expect(triggerFor(a.db, pageId(a, 'team'), new Date(CLOSED))).toBeNull();

    // An any-hours every-page trigger shows after hours, under the page's office-only ones.
    const anyHours = made(a, { name: 'Any time', message: 'Leave us a message any time.', hours: 'any' });
    expect(triggerFor(a.db, home, new Date(CLOSED))?.id).toBe(anyHours);
    expect(triggerFor(a.db, home, new Date(OPEN))?.id).toBe(own);

    // The widget's config carries it, as page copy.
    clockMs = OPEN;
    const cfg = await a.app.inject({ method: 'GET', url: '/api/public/chat/config?page=home', headers: { host: SITE } });
    expect(cfg.json<{ trigger: unknown }>().trigger).toEqual({ id: own, message: 'Book a cleaning in a minute.', delay_s: 12 });
    clockMs = CLOSED;
    const late = await a.app.inject({ method: 'GET', url: '/api/public/chat/config?page=home', headers: { host: SITE } });
    expect(late.json<{ trigger: unknown }>().trigger).toEqual({ id: anyHours, message: 'Leave us a message any time.', delay_s: 8 });
  });

  it('a trigger message with a price is refused', async () => {
    const a = await app();
    const priced = createTrigger(a.db, input({ message: 'Cleanings are just $89 this month!' }), null);
    expect(priced).toMatchObject({ ok: false, code: 'guardrail' });
    expect(priced.ok ? [] : priced.hits).toContain('amount');
    const spanish = createTrigger(a.db, input({ message: 'La limpieza cuesta 89 dólares.' }), null);
    expect(spanish).toMatchObject({ ok: false, code: 'guardrail' });
    expect(a.db.prepare('SELECT count(*) FROM chat_triggers').pluck().get()).toBe(0);

    // An edit is checked the same way, and leaves the trigger as it was.
    const id = made(a, {});
    expect(updateTrigger(a.db, id, input({ message: 'Whitening for $199.' }))).toMatchObject({ ok: false, code: 'guardrail' });
    expect(listTriggers(a.db, new Date(OPEN)).map((x) => x.message)).toEqual(['Questions about a first visit? Ask us here.']);

    // The other limits: a name 1–60, a message 1–160, a delay 0–120, a published page, at most 20.
    for (const bad of [{ name: '' }, { name: 'x'.repeat(61) }, { message: 'x'.repeat(161) }, { delay_seconds: 121 }, { page_id: 99_999 }]) {
      expect(createTrigger(a.db, input(bad), null).ok, JSON.stringify(bad)).toBe(false);
    }
    for (let i = 1; i < 20; i++) made(a, { name: `Trigger ${i}` });
    expect(createTrigger(a.db, input({ name: 'The 21st' }), null)).toMatchObject({ ok: false, code: 'limit' });
  });

  it('started and booked count this month', async () => {
    const a = await app();
    const home = pageId(a, 'home');
    const counted = made(a, { name: 'Counted', page_id: home });
    const disabled = made(a, { name: 'Disabled', page_id: home });
    expect(setTriggerStatus(a.db, disabled, false)).toMatchObject({ ok: true });

    // A chat started last month, with the trigger: not this month's.
    clockMs = Date.parse('2026-10-28T10:00:00-07:00');
    expect((await chat(a, { trigger_id: counted })).statusCode).toBe(200);
    clockMs = OPEN;
    // This month: two with the trigger, one naming an unknown trigger, one a disabled one, one with none.
    const first = await chat(a, { trigger_id: counted });
    const second = await chat(a, { trigger_id: counted });
    expect((await chat(a, { trigger_id: 999 })).statusCode).toBe(200);
    expect((await chat(a, { trigger_id: disabled })).statusCode).toBe(200);
    expect((await chat(a, {})).statusCode).toBe(200);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    // Only an enabled trigger's id is kept on chat_started.
    expect(startedTrigger(a)).toEqual([counted, counted, counted, null, null, null]);

    const convs = a.db.prepare("SELECT conversation_id FROM conversation_events WHERE type = 'chat_started' ORDER BY id").pluck().all() as number[];
    const [lastMonth, one, two] = convs as [number, number, number];
    // One booked on its own thread this month; one held from chat and booked by YES on the text thread.
    addEvent(a.db, one, 'visit_booked', { appointment_id: 'apt_1', rescheduled: false, via: 'book_visit' }, { kind: 'assistant' });
    const sms = recordInbound(a.db, { channel: 'sms', address: '+16025550181', body: 'YES' }).conversation.id;
    a.db
      .prepare(
        `INSERT INTO booking_holds (public_id, state, source, type, date, start, end, provider_id, conversation_id, origin_conversation_id, created_at, expires_at, closed_at)
         VALUES ('bh_AAAAAAAAAAAAAAAAAAAAAA', 'booked', 'chat', 'prophy', '2026-11-12', '09:00', '10:00', 'prov_a', ?, ?, ?, ?, ?)`,
      )
      .run(sms, two, new Date(OPEN).toISOString(), new Date(OPEN + 600_000).toISOString(), new Date(OPEN).toISOString());
    // Last month's chat booked last month: not this month's.
    addEvent(a.db, lastMonth, 'visit_booked', { appointment_id: 'apt_0', rescheduled: false, via: 'book_visit' }, { kind: 'assistant' }, '2026-10-28T18:00:00.000Z');

    const listed = listTriggers(a.db, new Date(OPEN));
    expect(listed.find((x) => x.id === counted)).toMatchObject({ started_month: 2, booked_month: 2, page: { id: home, path: '/' } });
    expect(listed.find((x) => x.id === disabled)).toMatchObject({ started_month: 0, booked_month: 0, enabled: false });
    // A deleted trigger is gone; its chats keep their events.
    expect(deleteTrigger(a.db, disabled)).toBe(true);
    expect(listTriggers(a.db, new Date(OPEN)).map((x) => x.id)).toEqual([counted]);
  });
});
