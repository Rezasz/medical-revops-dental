// FD-75's content API through the real app (consent and approval end to end are consent.test.ts's and the attack test's).
// Names are invented. The clock is frozen on Tuesday 2026-11-10 at 10:00 in Phoenix.
import { afterEach, describe, expect, it } from 'vitest';
import { addCrmPatient, authCookie, buildTestApp, fakeChatModel, freezeClock, seedAgent, type TestApp } from '../../test/helpers.js';
import type { ContentItem, ContentStatus, QuotableReview } from '../contracts.js';
import { createTeam } from '../conversations/teams.js';
import { CONTENT_APPROVAL_SEED } from '../exceptions/approvals.js';
import { storeReviewPage } from '../reputation/store.js';
import { seedWorkflows } from '../workflows/store.js';

let t: TestApp | null = null;
let restore: (() => void) | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
  restore?.();
  restore = null;
});

const POST = { type: 'social_post', title: 'Check-up season', body: 'A bright smile starts with a check-up. #smile', visual: null, channels: ['instagram'], tags: ['seo'], featured_patient_id: null };

async function rig() {
  restore = freezeClock('2026-11-10T17:00:00.000Z');
  t = await buildTestApp({ chatModel: fakeChatModel(() => ({ content: JSON.stringify({ title: 'Gentle care', body: 'Gentle care for every smile. #smile #care #phoenix', visual: 'A calm room' }), tool_calls: [] })) });
  const app = t;
  createTeam(app.db, { key: 'front_office', name: 'Front Office' });
  seedWorkflows(app.db, 'atlantic', [CONTENT_APPROVAL_SEED]);
  const member = seedAgent(app.db, { first_name: 'Odo', last_name: 'Quarry' });
  const cookie = authCookie(app.app, app.db, { kind: 'staff', staff_id: member.id, role: 'staff' });
  const call = async <T = Record<string, unknown>>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown): Promise<{ status: number; body: T; raw: string }> => {
    const res = await app.app.inject({ method, url, headers: { cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : {}) as T, raw: res.body };
  };
  return { app, call };
}

describe('the content API', () => {
  it('the library pages newest first with counts; an item round-trips through create, read, edit, submit and delete', async () => {
    const r = await rig();
    const made: ContentItem[] = [];
    for (let n = 1; n <= 5; n++) {
      const res = await r.call<{ item: ContentItem }>('POST', '/api/content', { ...POST, title: `Post ${n}`, ...(n === 5 ? { type: 'blog_article', channels: ['website'] } : {}) });
      expect(res.status).toBe(201);
      made.push(res.body.item);
    }
    expect(made[0]).toMatchObject({ status: 'drafting', source: 'manual', ai: false, version: 1, hits: [] });

    type Page = { items: ContentItem[]; next: string | null; counts: Record<ContentStatus, number> };
    const first = await r.call<Page>('GET', '/api/content?type=social_post&limit=3');
    expect(first.body.items.map((i) => i.title)).toEqual(['Post 4', 'Post 3', 'Post 2']);
    expect(first.body.counts).toMatchObject({ drafting: 4, in_review: 0 });
    const second = await r.call<Page>('GET', `/api/content?type=social_post&limit=3&cursor=${first.body.next}`);
    expect(second.body).toMatchObject({ next: null });
    expect(second.body.items.map((i) => i.title)).toEqual(['Post 1']);
    expect((await r.call<Page>('GET', '/api/content?tag=seo&status=drafting,in_review')).body.items).toHaveLength(5);
    expect((await r.call('GET', '/api/content?limit=101')).status).toBe(400);
    expect((await r.call('GET', '/api/content?cursor=nope')).status).toBe(400);

    const one = made[0]!;
    expect((await r.call<{ item: ContentItem }>('GET', `/api/content/${one.id}`)).body.item.title).toBe('Post 1');
    const edited = await r.call<{ item: ContentItem }>('PUT', `/api/content/${one.id}`, { ...POST, title: 'Post one', version: one.version });
    expect(edited.body.item).toMatchObject({ title: 'Post one', version: 2 });
    expect((await r.call('PUT', `/api/content/${one.id}`, { ...POST, version: 1 })).body).toEqual({ error: 'stale' });

    const submitted = await r.call<{ item: ContentItem }>('POST', `/api/content/${one.id}/submit`);
    expect(submitted.body.item).toMatchObject({ status: 'in_review' });
    expect(submitted.body.item.approval_id).not.toBeNull();
    // In review it cannot be deleted; a draft can.
    expect((await r.call('DELETE', `/api/content/${one.id}`)).body).toEqual({ error: 'bad_status' });
    expect(await r.call('DELETE', `/api/content/${made[1]!.id}`)).toMatchObject({ status: 200, body: { ok: true } });
    expect((await r.call('GET', `/api/content/${made[1]!.id}`)).status).toBe(404);

    // Generate, decline and schedule through the API.
    const gen = await r.call<{ item: ContentItem }>('POST', '/api/content/generate', { type: 'social_post', brief: 'Gentle care', tone: 'warm', channels: ['facebook'], tags: [], from_review_id: null });
    expect(gen.status).toBe(201);
    expect(gen.body.item).toMatchObject({ title: 'Gentle care', ai: true, source: 'generated', status: 'drafting' });
    const declined = await r.call<{ item: ContentItem }>('POST', `/api/content/${one.id}/decline`, { note: '  Shorter, please.  ' });
    expect(declined.body.item).toMatchObject({ status: 'drafting', review_note: 'Shorter, please.' });
    await r.call('POST', `/api/content/${one.id}/submit`);
    const cur = (await r.call<{ item: ContentItem }>('GET', `/api/content/${one.id}`)).body.item;
    expect((await r.call<{ item: ContentItem }>('POST', `/api/content/${one.id}/approve`, { version: cur.version })).body.item.status).toBe('approved');
    const at = '2026-11-12T17:00:00.000Z';
    expect((await r.call<{ item: ContentItem }>('POST', `/api/content/${one.id}/schedule`, { at })).body.item).toMatchObject({ status: 'scheduled', scheduled_for: at });
    expect((await r.call<{ item: ContentItem }>('POST', `/api/content/${one.id}/schedule`, { at: null })).body.item).toMatchObject({ status: 'approved', scheduled_for: null });
    expect((await r.call<{ item: ContentItem }>('POST', `/api/content/${one.id}/published`)).body.item).toMatchObject({ status: 'published', published_at: '2026-11-10T17:00:00.000Z' });
  });

  it('errors carry codes, field names and rule keys, never what was sent', async () => {
    const r = await rig();
    addCrmPatient(r.app.db, { id: 'p_c001', first_name: 'Marisela' });
    // An invalid body names the fields only.
    const bad = await r.call('POST', '/api/content', { ...POST, title: `zq9 ${'x'.repeat(130)}`, channels: ['website'] });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'invalid_request', message: 'invalid: title, channels' });
    // An unknown id is a bare 404, never echoed.
    for (const [m, url] of [['GET', '/api/content/987654'], ['POST', '/api/content/987654/submit'], ['POST', '/api/content/987654/consent-check']] as const) {
      const res = await r.call(m, url);
      expect([res.status, res.raw], url).toEqual([404, JSON.stringify({ error: 'not_found' })]);
    }
    // The check answers the hits: a featured patient's name is a hit whose match is never the name.
    const check = await r.call<{ hits: { key: string; match: string }[] }>('POST', '/api/content/check', { text: 'Marisela loves her smile, and it was $49.', featured_patient_id: 'p_c001' });
    expect(check.body.hits.map((h) => h.key).sort()).toEqual(['amount', 'patient_name']);
    expect(JSON.stringify(check.body)).not.toContain('Marisela');
    // Submit with a hit: 400 content_unsafe with the hits.
    const unsafe = (await r.call<{ item: ContentItem }>('POST', '/api/content', { ...POST, body: 'Cleanings from $49. #smile' })).body.item;
    const refused = await r.call<{ error: string; hits: { key: string }[] }>('POST', `/api/content/${unsafe.id}/submit`);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('content_unsafe');
    expect(refused.body.hits.map((h) => h.key)).toEqual(['amount']);
    // Request consent with nobody featured, and without a client_ref.
    expect((await r.call('POST', `/api/content/${unsafe.id}/request-consent`, { client_ref: 'w1' })).body).toEqual({ error: 'no_featured_patient' });
    expect((await r.call('POST', `/api/content/${unsafe.id}/request-consent`, {})).body).toEqual({ error: 'invalid_request', message: 'invalid: client_ref' });
    // Generate without a key, by its fixed sentence.
    r.app.deps.env.OPENAI_API_KEY = undefined;
    r.app.deps.env.DEEPINFRA_API_KEY = undefined;
    expect((await r.call('POST', '/api/content/generate', { type: 'social_post', brief: 'zq9 brief', tone: 'warm', channels: ['facebook'], tags: [], from_review_id: null })).body).toEqual({
      error: 'no_model',
      message: 'Generate needs an LLM key. Write it yourself with New item.',
    });

    // Quotable reviews: 5 stars with a quotable excerpt, never the author.
    storeReviewPage(
      r.app.db,
      [
        { id: 'rv_a', seq: 1, platform: 'google', author: 'Wren Halloway', rating: 5, body: 'The front desk made everyone feel welcome and at ease. The whole place is spotless, calm and bright.', posted_at: '2026-11-09T17:00:00.000Z', reply: null },
        { id: 'rv_b', seq: 2, platform: 'google', author: 'Bram Okafor', rating: 4, body: 'The front desk made everyone feel welcome and at ease. The whole place is spotless, calm and bright.', posted_at: '2026-11-09T18:00:00.000Z', reply: null },
        { id: 'rv_c', seq: 3, platform: 'yelp', author: 'Ines Morrow', rating: 5, body: 'Lovely.', posted_at: '2026-11-09T19:00:00.000Z', reply: null },
      ],
      3,
    );
    const quotable = await r.call<{ reviews: QuotableReview[] }>('GET', '/api/content/quotable-reviews');
    expect(quotable.body.reviews).toEqual([
      { id: expect.any(Number), platform_name: 'Google', excerpt: 'The front desk made everyone feel welcome and at ease. The whole place is spotless, calm and bright.', posted_at: '2026-11-09T17:00:00.000Z' },
    ]);
    expect(quotable.raw).not.toMatch(/Wren|Halloway/);

    // A sentence holding the reviewer's own name is never quoted, and the name is never shown (FD-75's m7).
    storeReviewPage(
      r.app.db,
      [{ id: 'rv_d', seq: 4, platform: 'google', author: 'Zed Marlowe', rating: 5, body: 'Zed here, and the team made me feel at home. The whole place is spotless, calm and bright.', posted_at: '2026-11-09T20:00:00.000Z', reply: null }],
      4,
    );
    const named = await r.call<{ reviews: QuotableReview[] }>('GET', '/api/content/quotable-reviews');
    expect(named.body.reviews[0]).toEqual({ id: expect.any(Number), platform_name: 'Google', excerpt: 'The whole place is spotless, calm and bright.', posted_at: '2026-11-09T20:00:00.000Z' });
    expect(named.raw).not.toMatch(/Zed|Marlowe/);
  });
});
