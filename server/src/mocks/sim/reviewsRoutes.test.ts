import { afterEach, describe, expect, it } from 'vitest';
import { setClockForTests } from '../../lib/clock.js';
import { dentrixModule } from '../dentrix/module.js';
import { startMocks, type RunningMocks } from '../harness.js';
import { listReviewsOutbox } from '../messaging/outbox.js';
import { createReviewsModule } from '../reviews/module.js';
import { simModule } from './routes.js';

const NOW = Date.parse('2026-11-10T10:00:00-07:00');
const running: RunningMocks[] = [];
afterEach(async () => {
  setClockForTests(null);
  for (const r of running.splice(0)) await r.close();
});

async function boot(withReviews = true) {
  setClockForTests(() => NOW);
  const m = await startMocks({ modules: withReviews ? [dentrixModule, simModule, createReviewsModule()] : [dentrixModule, simModule] });
  running.push(m);
  const token = m.ctx.secret('MOCKS_SIMULATOR_TOKEN');
  const api = (path: string, init: { method?: string; body?: unknown; token?: string | null } = {}) =>
    fetch(`${m.url}/sim/api/reviews${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(init.token === null ? {} : { authorization: `Bearer ${init.token ?? token}` }),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  return { m, api };
}

describe("the simulator's Reviews tab", () => {
  it('serves the page under the pages\' CSP, and the nav marks it', async () => {
    const { m } = await boot();
    const page = await fetch(`${m.url}/sim/reviews`);
    expect(page.status).toBe(200);
    const call = await fetch(`${m.url}/sim/call`);
    expect(page.headers.get('content-security-policy')).toBe(call.headers.get('content-security-policy'));
    const html = await page.text();
    expect(html).toContain('<a href="/sim/reviews" aria-current="page">Reviews</a>');
    expect(html).toContain('<a href="/sim/call">Calls</a>');
    // Text goes in as text, never as markup.
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(await (await fetch(`${m.url}/sim`)).text()).toContain('<a href="/sim/reviews">Reviews</a>');
  });

  it('posts a review on a connected platform, lists it with the replies, and queues the webhook', async () => {
    const { m, api } = await boot();
    expect((await api('', { token: null })).status).toBe(401);
    expect((await api('', { token: 'x'.repeat(48) })).status).toBe(401);

    const first = await api('');
    expect(first.status).toBe(200);
    const listed = (await first.json()) as { platforms: { key: string; name: string }[]; reviews: { reply: unknown }[] };
    expect(listed.platforms.map((p) => p.name)).toEqual(['Facebook', 'Google', 'Healthgrades', 'Yelp']);
    expect(listed.reviews).toHaveLength(30);
    expect(listed.reviews.some((r) => r.reply !== null)).toBe(true);

    const made = await api('', { method: 'POST', body: { platform: 'google', author: 'Pell T.', rating: 2, body: 'The wait was long.' } });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    const after = (await (await api('')).json()) as { reviews: { id: string; author: string; platform_name: string; rating: number; reply: unknown }[] };
    expect(after.reviews[0]).toMatchObject({ id, author: 'Pell T.', platform_name: 'Google', rating: 2, reply: null });
    expect(listReviewsOutbox(m.ctx).map((e) => [e.event.id, e.event.type])).toEqual([[id, 'review.created']]);

    expect((await api('', { method: 'POST', body: { platform: 'zocdoc', author: 'Pell T.', rating: 5, body: 'Nice.' } })).status).toBe(409);
    const bad = await api('', { method: 'POST', body: { platform: 'google', author: 'Wobblesnatch', rating: 9, body: '' } });
    expect(bad.status).toBe(400);
    const text = await bad.text();
    expect(JSON.parse(text)).toEqual({ error: 'invalid_request', fields: ['rating', 'body'] });
    expect(text).not.toContain('Wobblesnatch');
  });

  it('answers unavailable when the reviews module is not loaded', async () => {
    const { api } = await boot(false);
    expect((await api('')).status).toBe(503);
  });
});
