import { createHmac } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { freezeClock, tmpDb, type TmpDb } from '../../test/helpers.js';
import type { PageContent } from '../contracts.js';
import type { Db } from '../db/core.js';
import { setClockForTests } from '../lib/clock.js';
import {
  countSite,
  insertPage,
  listPages,
  pageByKey,
  pageByPath,
  pageSummaries,
  parseAttribution,
  recordAttribution,
  recordView,
  siteStats,
} from './store.js';

let tmp: TmpDb | null = null;
let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
  setClockForTests(null);
  tmp?.cleanup();
  tmp = null;
});

// 10:00 in Phoenix on a Tuesday, and the days after it.
const DAY1 = '2026-11-10';
const at = (day: string, time = '10:00'): string => `${day}T${time}:00-07:00`;
const IP = '203.0.113.47';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

const content: PageContent = { sections: [{ id: 's1', kind: 'booking_band', title: 'Book', text: 'Online.', button_label: 'Book' }], seo: { title: 'Home', description: 'Hi.' } };

function setup(): { db: Db; home: number; team: number } {
  tmp = tmpDb();
  restore = freezeClock(at(DAY1));
  const home = insertPage(tmp.db, { key: 'home', path: '/', nav_label: 'Home', position: 1, content });
  const team = insertPage(tmp.db, { key: 'team', path: '/team', nav_label: 'Meet the team', position: 2, content });
  return { db: tmp.db, home, team };
}

const daily = (db: Db, day: string, pageId: number) =>
  db.prepare('SELECT views, visitors, chats, bookings, forms FROM site_daily WHERE day = ? AND page_id = ?').get(day, pageId) as
    | { views: number; visitors: number; chats: number; bookings: number; forms: number }
    | undefined;
const marks = (db: Db) => db.prepare('SELECT day, mark, page_id FROM site_visitor_marks ORDER BY day, page_id').all() as { day: string; mark: Buffer; page_id: number }[];
function salt(db: Db): { day: string; salt: string } {
  const value = db.prepare("SELECT value FROM settings WHERE key = 'site_visit_salt'").pluck().get();
  expect(value, 'the site_visit_salt setting').toBeTypeOf('string');
  return JSON.parse(value as string) as { day: string; salt: string };
}

describe('pages', () => {
  it('reads published pages by path and key; an unpublished or archived one is not there', () => {
    const { db, home } = setup();
    expect(pageByPath(db, '/')?.id).toBe(home);
    expect(pageByKey(db, 'team')?.path).toBe('/team');
    db.prepare('UPDATE site_pages SET archived = 1 WHERE key = ?').run('team');
    expect(pageByPath(db, '/team')).toBeNull();
    expect(pageByKey(db, 'team')).toBeNull();
    db.prepare('UPDATE site_pages SET published = NULL, published_version = NULL WHERE id = ?').run(home);
    expect(pageByPath(db, '/')).toBeNull();
    expect(listPages(db).map((p) => p.key)).toEqual(['home']);
  });
});

describe('counts without cookies', () => {
  it('a view counts a visitor once per page and once for the site per day, and stores no IP', () => {
    const { db, home, team } = setup();
    recordView(db, home, IP, UA);
    recordView(db, home, IP, UA);
    recordView(db, team, IP, UA);
    expect(daily(db, DAY1, home)).toEqual({ views: 2, visitors: 1, chats: 0, bookings: 0, forms: 0 });
    expect(daily(db, DAY1, team)).toMatchObject({ views: 1, visitors: 1 });
    expect(daily(db, DAY1, 0)).toMatchObject({ views: 3, visitors: 1 });
    // Another browser on the same address is another visitor.
    recordView(db, home, IP, `${UA} Edg/131.0`);
    expect(daily(db, DAY1, home)).toMatchObject({ views: 3, visitors: 2 });
    expect(daily(db, DAY1, 0)).toMatchObject({ views: 4, visitors: 2 });
    // Neither the address nor the user agent is anywhere in the database file.
    const file = db.serialize();
    for (const needle of [IP, UA, 'Macintosh', '203.0.113']) expect(file.includes(Buffer.from(needle)), needle).toBe(false);
  });

  it('bot user agents are not counted', () => {
    const { db, home } = setup();
    for (const bot of ['Googlebot/2.1 (+http://www.google.com/bot.html)', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'facebookexternalhit crawler', 'Slackbot-LinkExpanding 1.0', 'Twitterbot spider', 'WhatsApp link preview', 'Mozilla/5.0 HeadlessChrome/131.0', 'BOT']) {
      expect(recordView(db, home, IP, bot), bot).toBe(false);
    }
    expect(daily(db, DAY1, home)).toBeUndefined();
    expect(marks(db)).toEqual([]);
    expect(recordView(db, home, IP, UA)).toBe(true);
    expect(daily(db, DAY1, 0)).toMatchObject({ views: 1, visitors: 1 });
  });

  it('a mark is 16 bytes of HMAC over ip and user agent, and the stored row holds neither', () => {
    const { db, home } = setup();
    recordView(db, home, IP, UA);
    const s = salt(db);
    expect(s.day).toBe(DAY1);
    expect(Buffer.from(s.salt, 'base64')).toHaveLength(32);
    const expected = createHmac('sha256', Buffer.from(s.salt, 'base64')).update(`${IP}\n${UA}`).digest().subarray(0, 16);
    const rows = marks(db);
    expect(rows.map((r) => r.page_id)).toEqual([0, home]);
    for (const r of rows) {
      expect(r.day).toBe(DAY1);
      expect(Buffer.isBuffer(r.mark)).toBe(true);
      expect(r.mark).toHaveLength(16);
      expect(r.mark.equals(expected)).toBe(true);
      expect(r.mark.toString('latin1')).not.toContain(IP);
    }
    // Every column of the row, as stored, is the day, the mark and the page.
    expect(Object.keys(db.prepare('SELECT * FROM site_visitor_marks LIMIT 1').get() as object).sort()).toEqual(['day', 'mark', 'page_id']);
  });

  it("the visit salt is replaced on a new practice day, and the day's first beacon deletes marks from before yesterday", () => {
    const { db, home } = setup();
    recordView(db, home, IP, UA);
    const first = salt(db);
    // Marks left from three and two days back: the next new day's first beacon removes everything before yesterday.
    const old = Buffer.alloc(16, 7);
    db.prepare('INSERT INTO site_visitor_marks (day, mark, page_id) VALUES (?, ?, 0), (?, ?, 0)').run('2026-11-07', old, '2026-11-08', old);
    // Later the same practice day (23:59 in Phoenix, 06:59 UTC the next day): the same salt, the same visitor.
    restore?.();
    restore = freezeClock(at(DAY1, '23:59'));
    recordView(db, home, IP, UA);
    expect(salt(db)).toEqual(first);
    expect(daily(db, DAY1, 0)).toMatchObject({ views: 2, visitors: 1 });
    expect(marks(db).map((m) => m.day)).toEqual(['2026-11-07', '2026-11-08', DAY1, DAY1]);

    // The next practice day: a new salt, so yesterday's visitor is today's new one; the marks before yesterday are gone.
    restore();
    restore = freezeClock(at('2026-11-11', '00:01'));
    recordView(db, home, IP, UA);
    const second = salt(db);
    expect(second.day).toBe('2026-11-11');
    expect(second.salt).not.toBe(first.salt);
    expect(daily(db, '2026-11-11', 0)).toMatchObject({ views: 1, visitors: 1 });
    expect(marks(db).map((m) => m.day)).toEqual([DAY1, DAY1, '2026-11-11', '2026-11-11']);
    const [y, t] = [marks(db).find((m) => m.day === DAY1)?.mark, marks(db).find((m) => m.day === '2026-11-11')?.mark];
    expect(y?.equals(t as Buffer)).toBe(false);

    // Two days on, yesterday's marks are the 11th's; the 10th's go.
    restore();
    restore = freezeClock(at('2026-11-12'));
    recordView(db, home, IP, UA);
    expect(new Set(marks(db).map((m) => m.day))).toEqual(new Set(['2026-11-11', '2026-11-12']));
  });

  it('two concurrent beacons from one visitor count one visitor', async () => {
    const { home } = setup();
    const file = (tmp as TmpDb).file;
    // Each round on a fresh practice day, so both connections also race to make the day's salt.
    for (const [i, day] of ['2026-11-13', '2026-11-14', '2026-11-15'].entries()) {
      const outcome = await raceBeacons(file, home, Date.parse(at(day)), IP, UA);
      expect(outcome, `round ${i}`).toEqual([true, true]);
      const db = (tmp as TmpDb).db;
      expect(daily(db, day, home), `round ${i}`).toMatchObject({ views: 2, visitors: 1 });
      expect(daily(db, day, 0), `round ${i}`).toMatchObject({ views: 2, visitors: 1 });
      expect(marks(db).filter((m) => m.day === day), `round ${i}`).toHaveLength(2);
    }
  });
});

describe('conversions and stats', () => {
  it('countSite adds to the page and to the site; stats sum 30 practice days and rate bookings over visitors', () => {
    const { db, home, team } = setup();
    expect(siteStats(db, new Date(at(DAY1)))).toMatchObject({ days: 30, visitors: 0, views: 0, bookings: 0, visitor_to_booking: null });
    recordView(db, home, IP, UA);
    recordView(db, team, '198.51.100.9', UA);
    countSite(db, home, 'chats');
    countSite(db, team, 'bookings');
    countSite(db, 0, 'forms');
    expect(daily(db, DAY1, home)).toMatchObject({ chats: 1, bookings: 0 });
    expect(daily(db, DAY1, team)).toMatchObject({ bookings: 1 });
    expect(daily(db, DAY1, 0)).toMatchObject({ visitors: 2, chats: 1, bookings: 1, forms: 1 });
    // A day 30 practice days back is outside the window; 29 back is inside.
    db.prepare('INSERT INTO site_daily (day, page_id, views, visitors, bookings) VALUES (?, 0, 50, 40, 9), (?, 0, 5, 4, 1)').run('2026-10-11', '2026-10-12');
    const s = siteStats(db, new Date(at(DAY1)));
    expect(s).toMatchObject({ days: 30, visitors: 6, views: 7, bookings: 2, forms: 1, chats: 1 });
    expect(s.visitor_to_booking).toBeCloseTo(2 / 6, 10);
    expect(s.trend).toHaveLength(30);
    expect(s.trend[0]).toEqual({ day: '2026-10-12', visitors: 4, bookings: 1 });
    expect(s.trend.at(-1)).toEqual({ day: DAY1, visitors: 2, bookings: 1 });
  });

  it('attributions keep only values on the pattern, and our click id only in its own shape', () => {
    const { db } = setup();
    expect(
      parseAttribution({
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'spring_cleaning-2026:v2',
        click_id: 'mrc_AbCdEfGhIjKlMnOpQrStUv',
        extra: 'x',
      }),
    ).toEqual({ utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'spring_cleaning-2026:v2', click_id: 'mrc_AbCdEfGhIjKlMnOpQrStUv' });
    expect(parseAttribution({ utm_source: 'a b', utm_medium: '<x>', utm_campaign: 'x'.repeat(65), click_id: 'gclid_123' })).toEqual({});
    expect(parseAttribution({ utm_source: 42, click_id: 'mrc_short' })).toEqual({});
    for (const raw of [null, undefined, 'utm_source=google', [], 7]) expect(parseAttribution(raw)).toEqual({});
    const id = recordAttribution(db, { source: 'chat', conversation_id: null, ref: null, page_id: 1, utm_source: 'google', click_id: 'mrc_AbCdEfGhIjKlMnOpQrStUv' });
    expect(db.prepare('SELECT source, page_id, utm_source, utm_medium, click_id, created_at FROM attributions WHERE id = ?').get(id)).toEqual({
      source: 'chat',
      page_id: 1,
      utm_source: 'google',
      utm_medium: null,
      click_id: 'mrc_AbCdEfGhIjKlMnOpQrStUv',
      created_at: new Date(at(DAY1)).toISOString(),
    });
  });

  it('a rate stops at 100% when conversions outrun the visitors counted; the counts stay raw', () => {
    const { db, home } = setup();
    recordView(db, home, IP, UA);
    countSite(db, home, 'chats');
    countSite(db, home, 'chats');
    countSite(db, 0, 'bookings');
    countSite(db, 0, 'bookings');
    const line = pageSummaries(db, new Date(at(DAY1))).find((p) => p.id === home);
    expect([line?.visitors_30d, line?.conversions_30d, line?.conversion_rate]).toEqual([1, 2, 1]);
    const s = siteStats(db, new Date(at(DAY1)));
    expect([s.visitors, s.bookings, s.visitor_to_booking]).toEqual([1, 2, 1]);
  });
});

/** Two worker threads, each on its own connection to the file, record the same visitor's view at the same instant. */
async function raceBeacons(file: string, pageId: number, clock: number, ip: string, ua: string): Promise<boolean[]> {
  const start = new Int32Array(new SharedArrayBuffer(4));
  const workers = [0, 1].map(
    () =>
      new Worker(new URL('./race.worker.mjs', import.meta.url), {
        execArgv: ['--experimental-transform-types', '--no-warnings'],
        workerData: { mode: 'beacon', file, clock, start: start.buffer, pageId, ip, ua },
      }),
  );
  const outcomes = workers.map(
    (w) =>
      new Promise<boolean>((resolve, reject) => {
        w.on('error', reject);
        w.on('message', (m: unknown) => {
          if (m !== 'ready') resolve((m as { counted: boolean }).counted);
        });
      }),
  );
  await Promise.all(workers.map((w) => new Promise((resolve) => w.once('message', resolve))));
  Atomics.store(start, 0, 1);
  Atomics.notify(start, 0);
  return Promise.all(outcomes);
}
