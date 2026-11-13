import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { authCookie, buildTestApp, freezeClock, seedAgent, testEnv, type TestApp } from '../../test/helpers.js';
import { seedConnectorsFromEnv } from '../connectors/seed.js';
import { createItem } from '../content/store.js';
import type { ContentInput, ContentSource, ContentStatus, SeoTag, VisibilityView } from '../contracts.js';
import { parseSettingsKey } from '../integrations/crypto.js';
import { setClockForTests, setDemoOffsetMs } from '../lib/clock.js';
import type { MockModule } from '../mocks/app.js';
import { startMocks, type RunningMocks } from '../mocks/harness.js';
import { readingsOn, scoresFrom, SEED_QUESTIONS } from '../mocks/visibility/data.js';
import { visibilityModule } from '../mocks/visibility/module.js';

const T0 = '2026-11-10T17:00:00.000Z'; // Tuesday 10:00 in Phoenix
const SEED = 20261110;
const MIN = 60_000;
const DAY = 86_400_000;
const up: RunningMocks[] = [];
const apps: TestApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.cleanup();
  for (const m of up.splice(0)) await m.close();
  setClockForTests(null);
  setDemoOffsetMs(0);
});

function countingVisibility(): { module: MockModule; calls: Map<string, number> } {
  const calls = new Map<string, number>();
  return {
    calls,
    module: {
      ...visibilityModule,
      register(app: FastifyInstance, ctx) {
        app.addHook('preHandler', async (req) => {
          const name = (req.body as { method?: string; params?: { name?: string } } | undefined)?.params?.name;
          if ((req.body as { method?: string } | undefined)?.method === 'tools/call' && name) calls.set(name, (calls.get(name) ?? 0) + 1);
        });
        return visibilityModule.register(app, ctx);
      },
    },
  };
}

async function rig(opts: { connector?: boolean } = {}) {
  let clockMs = Date.parse(T0);
  setClockForTests(() => clockMs);
  const counter = countingVisibility();
  const mocks = await startMocks({ modules: [counter.module], seed: SEED });
  up.push(mocks);
  const env = testEnv({ SEED_CONNECTORS: 'mocks', MOCKS_URL: mocks.url, MOCK_VISIBILITY_TOKEN: opts.connector === false ? undefined : mocks.token('visibility') });
  const t = await buildTestApp({ env });
  apps.push(t);
  seedConnectorsFromEnv(t.db, env, parseSettingsKey(env.SETTINGS_KEY));
  t.deps.connectors.reload();
  const admin = seedAgent(t.db, { first_name: 'Ines', last_name: 'Varga', role: 'admin' });
  const staff = seedAgent(t.db, { first_name: 'Odo', last_name: 'Quarry' });
  const cookies = {
    owner: authCookie(t.app, t.db, { kind: 'owner' }),
    admin: authCookie(t.app, t.db, { kind: 'staff', staff_id: admin.id, role: 'admin' }),
    staff: authCookie(t.app, t.db, { kind: 'staff', staff_id: staff.id, role: 'staff' }),
  };
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, who: keyof typeof cookies | null = 'admin', payload?: unknown) =>
    t.app.inject({ method, url, headers: who === null ? {} : { cookie: cookies[who] }, ...(payload === undefined ? {} : { payload: payload as object }) });
  const view = async (who: keyof typeof cookies = 'admin'): Promise<VisibilityView> => (await call('GET', '/api/visibility', who)).json() as VisibilityView;
  const add = (query: unknown, who: keyof typeof cookies = 'admin') => call('POST', '/api/visibility/questions', who, { query });
  const count = (tool: string): number => counter.calls.get(tool) ?? 0;
  const audit = () => t.db.prepare("SELECT action, target_kind, target_id, detail FROM audit_log WHERE action LIKE 'visibility.%' ORDER BY id").all() as { action: string; target_kind: string | null; target_id: string | null; detail: string }[];
  return { t, mocks, call, view, add, count, audit, tick: (ms: number) => (clockMs += ms) };
}

describe('the visibility routes', () => {
  it('staff read; only admins refresh, add and remove (403 otherwise)', async () => {
    const r = await rig();
    // Signed out: 401 everywhere.
    expect((await r.call('GET', '/api/visibility', null)).statusCode).toBe(401);

    // Before any sync the view is empty but says the connector is there.
    const empty = await r.view('staff');
    expect(empty).toMatchObject({ connector: true, as_of: null, synced_at: null, error: null, questions: [], queue: [] });
    expect(empty.scores.map((s) => [s.key, s.value, s.trend])).toEqual([
      ['google_position', null, []],
      ['ai_share', null, []],
      ['answers_owned', null, []],
      ['aio_citations', null, []],
    ]);

    // Staff: 403 on the three writes, and the provider is never asked.
    for (const [method, url, payload] of [
      ['POST', '/api/visibility/refresh', undefined],
      ['POST', '/api/visibility/questions', { query: 'orthodontist in ahwatukee' }],
      ['DELETE', '/api/visibility/questions/q_0001', undefined],
    ] as const) {
      const res = await r.call(method, url, 'staff', payload);
      expect([url, res.statusCode, res.json()]).toEqual([url, 403, { error: 'forbidden' }]);
    }
    expect([r.count('get_scores'), r.count('list_tracked_queries'), r.count('add_tracked_query'), r.count('remove_tracked_query')]).toEqual([0, 0, 0, 0]);

    // An admin refreshes, and staff then read the four scores with their labels, the table and the sync time.
    const refreshed = await r.call('POST', '/api/visibility/refresh', 'admin');
    expect(refreshed.statusCode).toBe(200);
    const seen = await r.view('staff');
    expect(seen).toMatchObject({ connector: true, as_of: '2026-11-10', synced_at: T0, error: null });
    expect(seen.questions.map((q) => q.id)).toEqual(SEED_QUESTIONS.map((q) => q.id));
    expect(seen.scores.map((s) => [s.key, s.label, s.unit, s.better])).toEqual([
      ['google_position', 'Average Google position', 'position', 'lower'],
      ['ai_share', 'Share of AI answers', 'percent', 'higher'],
      ['answers_owned', 'Answers owned', 'count', 'higher'],
      ['aio_citations', 'AI Overview citations', 'count', 'higher'],
    ]);
    // Value, trend and the four-week change, from the provider's own model on the same days.
    const on = (date: string) => scoresFrom(SEED_QUESTIONS.map((q) => readingsOn(SEED, q.id, [date])[0]!));
    const [today, fourWeeksAgo] = [on('2026-11-10'), on('2026-10-13')];
    for (const s of seen.scores) {
      expect(s.value, s.key).toBe(today[s.key]);
      expect(s.trend, s.key).toHaveLength(12);
      expect(s.trend.at(-1), s.key).toEqual({ date: '2026-11-10', value: today[s.key] });
      const was = fourWeeksAgo[s.key];
      expect(s.delta_4w, s.key).toBe(today[s.key] === null || was === null ? null : Math.round((today[s.key]! - was) * 10) / 10);
    }
    // An admin is the owner or a staff admin.
    expect((await r.call('POST', '/api/visibility/refresh', 'owner')).statusCode).toBe(429);
  });

  it('staff see no error class', async () => {
    const r = await rig();
    await r.call('POST', '/api/visibility/refresh', 'admin');
    expect((await r.view('admin')).error).toBeNull();
    // The provider goes away; Refresh now, once its 10 minutes are up, fails.
    await r.mocks.close();
    up.splice(0);
    r.tick(11 * MIN);
    const failed = await r.call('POST', '/api/visibility/refresh', 'admin');
    expect(failed.statusCode).toBe(200);
    expect((failed.json() as VisibilityView).error).toBe('unavailable');
    expect((await r.view('admin')).error).toBe('unavailable');
    expect((await r.view('owner')).error).toBe('unavailable');
    const staff = await r.call('GET', '/api/visibility', 'staff');
    expect((staff.json() as VisibilityView).error).toBeNull();
    expect(staff.body).not.toContain('unavailable');
    // The old data is still shown, with the time of the last good read.
    expect((staff.json() as VisibilityView).synced_at).toBe(T0);
    expect((staff.json() as VisibilityView).questions).toHaveLength(12);
  });

  it('a second refresh within 10 minutes is 429', async () => {
    const r = await rig();
    expect((await r.call('POST', '/api/visibility/refresh')).statusCode).toBe(200);
    expect(r.count('get_scores')).toBe(1);

    const second = await r.call('POST', '/api/visibility/refresh');
    expect([second.statusCode, second.json()]).toEqual([429, { error: 'refresh_limit' }]);
    expect(r.count('get_scores')).toBe(1);

    // The limit is on real time: a demo-time jump of a day does not lift it, nine minutes of real time do not either.
    setDemoOffsetMs(DAY);
    expect((await r.call('POST', '/api/visibility/refresh')).statusCode).toBe(429);
    r.tick(9 * MIN + 59_000);
    expect((await r.call('POST', '/api/visibility/refresh')).statusCode).toBe(429);
    expect(r.count('get_scores')).toBe(1);

    // Ten minutes after the first, it runs again.
    r.tick(1_000);
    expect((await r.call('POST', '/api/visibility/refresh')).statusCode).toBe(200);
    expect(r.count('get_scores')).toBe(2);
    expect(r.audit().filter((a) => a.action === 'visibility.refresh')).toHaveLength(2);
  });

  it('a refresh with no connector is 409 and the view says there is none', async () => {
    const r = await rig({ connector: false });
    const res = await r.call('POST', '/api/visibility/refresh');
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'no_connector' }]);
    expect(await r.view('staff')).toMatchObject({ connector: false, as_of: null, questions: [], queue: [] });
    const added = await r.add('orthodontist in ahwatukee');
    expect([added.statusCode, added.json()]).toEqual([409, { error: 'no_connector' }]);
    expect(r.audit()).toEqual([]);
  });

  it('a duplicate, a 51st, and a question with an @ or a phone-like number are refused', async () => {
    const r = await rig();
    await r.call('POST', '/api/visibility/refresh');
    const asked = (): number => r.count('add_tracked_query');

    // A question is added, folded, kept at once and audited by the provider's id.
    const ok = await r.add('  Orthodontist   in Ahwatukee ');
    expect(ok.statusCode).toBe(200);
    const body = ok.json() as VisibilityView;
    expect(body.questions).toHaveLength(13);
    expect(body.questions.at(-1)).toMatchObject({ id: 'q_0013', query: 'orthodontist in ahwatukee', checked_on: '2026-11-10' });
    expect(asked()).toBe(1);
    expect(r.audit().at(-1)).toMatchObject({ action: 'visibility.query_add', detail: '{"query":"q_0013"}' });
    // One sync after the add, besides the Refresh before it: the new question came from the provider's list too.
    expect(r.count('get_scores')).toBe(2);

    // Refused before the provider is asked: a duplicate (in any case), too short, too long, and not text.
    const dup = await r.add('ORTHODONTIST in ahwatukee');
    expect([dup.statusCode, dup.json()]).toEqual([409, { error: 'exists' }]);
    for (const bad of ['ab', '  a  ', 'x'.repeat(161), 42, null, '']) {
      const res = await r.add(bad);
      expect([String(bad).slice(0, 8), res.statusCode, (res.json() as { error: string }).error]).toEqual([String(bad).slice(0, 8), 400, 'invalid_request']);
    }
    // An @, or a run of seven digits however they are joined by spaces, dots, dashes or brackets, is a patient's detail.
    for (const personal of ['ask for maria@example.com', '(602) 555-0101', '602.555.0101 dentist', '602-555-0101', '6025550101', 'call 1 602 555 0101', 'ring ( 602 ) 555 . 0101 now', 'about 1234567 teeth']) {
      const res = await r.add(personal);
      expect([personal, res.statusCode, res.json()]).toEqual([personal, 400, { error: 'looks_personal' }]);
      expect(res.body, personal).not.toContain('602');
      expect(res.body, personal).not.toContain('@');
    }
    expect(asked()).toBe(1);
    // A zip code and a short run of digits are public search words.
    expect((await r.add('dentist 85016')).statusCode).toBe(200);
    expect((await r.add('open 24 7')).statusCode).toBe(200);
    expect((await r.add('about 123456 teeth')).statusCode).toBe(200);
    expect(asked()).toBe(4);
    expect((await r.view()).questions).toHaveLength(16);

    // Fifty is the most: 34 more reach it, the 51st is 409.
    for (let i = 17; i <= 50; i++) expect((await r.add(`invented patient question number ${i}`)).statusCode, `question ${i}`).toBe(200);
    expect((await r.view()).questions).toHaveLength(50);
    const full = await r.add('one question too many');
    expect([full.statusCode, full.json()]).toEqual([409, { error: 'questions_full' }]);
    expect(asked()).toBe(38);
    // The refusals wrote nothing to the audit log, and never the text.
    expect(r.audit().map((a) => a.action)).toEqual(['visibility.refresh', ...Array<string>(38).fill('visibility.query_add')]);
    expect(JSON.stringify(r.audit())).not.toContain('ahwatukee');
  });

  it('Remove drops a question, is audited by its id, and refuses an unknown one', async () => {
    const r = await rig();
    await r.call('POST', '/api/visibility/refresh');
    const res = await r.call('DELETE', '/api/visibility/questions/q_0001');
    expect(res.statusCode).toBe(200);
    expect((res.json() as VisibilityView).questions.map((q) => q.id)).toEqual(SEED_QUESTIONS.slice(1).map((q) => q.id));
    expect(r.count('remove_tracked_query')).toBe(1);
    expect(r.count('get_scores')).toBe(2);
    expect(r.audit().at(-1)).toMatchObject({ action: 'visibility.query_remove', detail: '{"query":"q_0001"}' });
    for (const id of ['q_0001', 'q_9999', 'x..y', 'a%20b']) {
      const gone = await r.call('DELETE', `/api/visibility/questions/${id}`);
      expect([id, gone.statusCode, gone.json()]).toEqual([id, 404, { error: 'not_found' }]);
    }
    expect(r.count('remove_tracked_query')).toBe(1);
  });

  it('the queue lists only tagged items, in status order, at most 12', async () => {
    const r = await rig();
    const day = (offset: number) => new Date(Date.parse(T0) + offset * DAY).toISOString();
    const staff = { kind: 'system' } as const;
    const make = (title: string, tags: SeoTag[], status: ContentStatus, over: { published_at?: string | null; updated_at?: string; source?: ContentSource } = {}): number => {
      const input: ContentInput & { source: ContentSource; source_ref: null; ai: boolean } = {
        type: 'blog_article',
        title,
        body: 'Invented article text about caring for your teeth.',
        visual: null,
        channels: ['website'],
        tags,
        featured_patient_id: null,
        source: over.source ?? 'manual',
        source_ref: null,
        ai: false,
      };
      const id = createItem(r.t.db, input, staff).id;
      r.t.db.prepare('UPDATE content_items SET status = ?, published_at = ?, updated_at = ? WHERE id = ?').run(status, over.published_at ?? null, over.updated_at ?? day(-1), id);
      return id;
    };
    // Tagged: two in each open status, newest edit first within a status; published 5 days ago is in, 31 days ago is out.
    const draftingOld = make('drafting old', ['seo'], 'drafting', { updated_at: day(-9) });
    const draftingNew = make('drafting new', ['aio'], 'drafting', { updated_at: day(-2) });
    const approved = make('approved', ['geo', 'seo'], 'approved');
    const scheduled = make('scheduled', ['aeo'], 'scheduled');
    const needsConsent = make('needs consent', ['seo'], 'needs_consent');
    const inReviewOld = make('in review old', ['seo'], 'in_review', { updated_at: day(-5) });
    const inReviewNew = make('in review new', ['geo'], 'in_review', { updated_at: day(-1) });
    const recent = make('published recently', ['seo'], 'published', { published_at: day(-5) });
    make('published long ago', ['seo'], 'published', { published_at: day(-31) });
    // Not tagged for search, or tagged for none.
    make('untagged', [], 'in_review');
    make('another tag', [], 'approved');

    const queue = (await r.view('staff')).queue;
    expect(queue.map((i) => i.title)).toEqual([
      'in review new',
      'in review old',
      'needs consent',
      'approved',
      'scheduled',
      'drafting new',
      'drafting old',
      'published recently',
    ]);
    expect(queue.map((i) => i.id)).toEqual([inReviewNew, inReviewOld, needsConsent, approved, scheduled, draftingNew, draftingOld, recent]);
    expect(queue.find((i) => i.id === approved)?.tags).toEqual(['geo', 'seo']);

    // More than twelve: the first twelve of the same order.
    for (let i = 0; i < 8; i++) make(`more ${i}`, ['seo'], 'in_review', { updated_at: day(-10 - i) });
    const capped = (await r.view('staff')).queue;
    expect(capped).toHaveLength(12);
    expect(capped.map((i) => i.title)).toEqual([
      'in review new',
      'in review old',
      'more 0',
      'more 1',
      'more 2',
      'more 3',
      'more 4',
      'more 5',
      'more 6',
      'more 7',
      'needs consent',
      'approved',
    ]);
  });
  it('a question with full-width digits or a full-width @ is a patient detail too', async () => {
    const r = await rig();
    await r.call('POST', '/api/visibility/refresh');
    for (const personal of ['６０２　５５５　０１０１', 'dentist for ６０２-５５５-０１０１', 'ask maria＠example.com', '６０２５５５０１０１']) {
      const res = await r.add(personal);
      expect([personal, res.statusCode, res.json()]).toEqual([personal, 400, { error: 'looks_personal' }]);
    }
    expect(r.count('add_tracked_query')).toBe(0);
  });
});
