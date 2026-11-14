// FD-76's review-to-post over a real database, a scripted model (never the real one) and invented names. The clock is
// Monday 2026-11-09 at 10:00 in Phoenix (17:00Z). The practice week runs Monday 00:00 (07:00Z) to the next Monday.
import { afterEach, describe, expect, it } from 'vitest';
import { fakeChatModel, makeDeps, seedAgent, testEnv, type FakeChatModel, type TestDeps, type TmpDb } from '../../../test/helpers.js';
import type { ChatRequest } from '../../contracts.js';
import type { Db } from '../../db/core.js';
import { setClockForTests } from '../../lib/clock.js';
import { storeReviewPage } from '../../reputation/store.js';
import { runAutomations, switchAutomation } from '../automations.js';
import { getItem } from '../store.js';

let made: { deps: TestDeps; tmp: TmpDb } | null = null;
afterEach(async () => {
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = null;
  setClockForTests(null);
});

const PRAISE = 'The front desk made everyone feel welcome and at ease. The whole place is spotless, calm and bright.';
const QUOTE = '“The front desk made everyone feel welcome and at ease. The whole place is spotless, calm and bright.”\n— A Google review ★★★★★';
const FIXED = 'Words like these are why we do what we do. Thank you for sharing.';
const CAPTION = 'Kind words from our community mean the world to this team. #smile #phoenix #thankyou';
const answer = (body: string): string => JSON.stringify({ title: 'Kind words', body, visual: 'A warm, bright waiting room' });

function rig(reply: (req: ChatRequest, i: number) => string = () => answer(CAPTION), env: Parameters<typeof testEnv>[0] = {}) {
  let clockMs = Date.parse('2026-11-09T17:00:00.000Z');
  setClockForTests(() => clockMs);
  const model: FakeChatModel = fakeChatModel((req, i) => ({ content: reply(req, i), tool_calls: [] }));
  made = makeDeps({ chatModel: model, env: testEnv(env) });
  const { deps } = made;
  seedAgent(deps.db, { first_name: 'Odo', last_name: 'Quarry' });
  const signal = new AbortController().signal;
  let seq = 0;
  /** A review the mirror stores; the id it gets is the one the automation names. */
  const review = (o: { author?: string; rating?: number; body?: string; at: string; platform?: 'google' | 'yelp' }): number => {
    seq += 1;
    const { added } = storeReviewPage(deps.db, [{ id: `rv_${seq}`, seq, platform: o.platform ?? 'google', author: o.author ?? 'Bram Okafor', rating: o.rating ?? 5, body: o.body ?? PRAISE, posted_at: o.at, reply: null }], seq + 1);
    return added[0]!;
  };
  return {
    deps,
    db: deps.db,
    model,
    review,
    at: (iso: string) => void (clockMs = Date.parse(iso)),
    on: (iso: string) => {
      const keep = clockMs;
      clockMs = Date.parse(iso);
      switchAutomation(deps.db, 'review_to_post', true, { kind: 'system' });
      clockMs = keep;
    },
    run: (only?: string) => runAutomations(deps, new Date(clockMs), signal, only),
    posts: (db: Db = deps.db) => db.prepare("SELECT id FROM content_items WHERE source = 'review' ORDER BY id").pluck().all() as number[],
  };
}

describe('the review to post automation', () => {
  it('a new 5★ review makes one post with the anonymous quote', async () => {
    const r = rig();
    r.on('2026-11-08T19:00:00.000Z'); // Sunday noon
    const id = r.review({ at: '2026-11-09T16:00:00.000Z' });
    expect(await r.run()).toEqual({ review_to_post: 1 });
    const [postId] = r.posts();
    const item = getItem(r.db, postId!)!;
    // The model's caption, then the code's quote, word for word, with the fixed attribution.
    expect(item).toMatchObject({
      type: 'social_post',
      title: 'Kind words',
      body: `${CAPTION}\n\n${QUOTE}`,
      visual: 'A warm, bright waiting room',
      channels: ['instagram', 'facebook'],
      source: 'review',
      source_ref: String(id),
      source_label: 'From a 5★ Google review',
      ai: true,
      status: 'in_review',
      hits: [],
    });
    // One model call, with the excerpt as data and neither the reviewer's name nor anything else of the review.
    expect(r.model.requests).toHaveLength(1);
    const sent = JSON.stringify(r.model.requests[0]?.messages);
    expect(sent).toContain('<review_excerpt>');
    expect(sent).toContain('welcome and at ease');
    for (const s of [sent, item.body, item.title, JSON.stringify(item)]) expect(s).not.toMatch(/Bram|Okafor|rv_/);
    expect(r.db.prepare("SELECT source_ref FROM content_automation_runs WHERE automation = 'review_to_post'").pluck().all()).toEqual([`review:${id}`]);
    // Once: the next tick makes nothing and asks the model nothing.
    expect(await r.run()).toEqual({ review_to_post: 0 });
    expect(r.posts()).toHaveLength(1);
    expect(r.model.requests).toHaveLength(1);
  });

  it('a caption with a hit, an answer that is not JSON, and no model all give the fixed caption, not ai', async () => {
    const answers = [answer('Two cleanings for $99 this spring. Book today. #smile #phoenix #dentist'), 'Here is your caption!', answer(CAPTION)];
    const r = rig((_req, i) => answers[i] ?? answer(CAPTION));
    r.on('2026-11-08T19:00:00.000Z');
    for (const at of ['2026-11-09T15:00:00.000Z', '2026-11-09T15:30:00.000Z']) r.review({ at });
    expect(await r.run()).toEqual({ review_to_post: 2 });
    const [priced, junk] = r.posts().map((id) => getItem(r.db, id)!);
    for (const item of [priced!, junk!]) {
      expect(item).toMatchObject({ body: `${FIXED}\n\n${QUOTE}`, ai: false, status: 'in_review', hits: [] });
      expect(item.title).not.toBe('');
    }
    // The model's own words, with the price, are nowhere.
    expect(JSON.stringify([priced, junk])).not.toMatch(/\$99|Two cleanings/);
    expect(r.model.requests).toHaveLength(2);

    // No key at all: the fixed caption straight away, and the model is never called.
    const none = rig(() => answer(CAPTION));
    none.model.keyed = false;
    none.on('2026-11-08T19:00:00.000Z');
    none.review({ at: '2026-11-09T16:00:00.000Z' });
    expect(await none.run()).toEqual({ review_to_post: 1 });
    expect(getItem(none.db, none.posts()[0]!)).toMatchObject({ body: `${FIXED}\n\n${QUOTE}`, ai: false, source: 'review' });
    expect(none.model.requests).toHaveLength(0);
    expect(new Set(none.model.asked)).toEqual(new Set(['content_series']));
    expect(none.db.prepare("SELECT last_error FROM content_automations WHERE key = 'review_to_post'").pluck().get()).toBeNull();
  });

  it('a review with nothing quotable makes none', async () => {
    const r = rig();
    r.on('2026-11-08T19:00:00.000Z');
    r.review({ at: '2026-11-09T15:00:00.000Z', body: 'Lovely. Odo was great.' }); // staff name and under 40 characters
    r.review({ at: '2026-11-09T15:10:00.000Z', body: 'My bill was lower than expected. My copay was tiny. It cost me $40.' }); // all billing
    r.review({ at: '2026-11-09T15:20:00.000Z', rating: 4 }); // not 5★
    r.review({ at: '2026-11-09T15:30:00.000Z', author: 'Wren Halloway', body: 'Wren here, and the team was lovely. Halloway is my name.' }); // only the author's own name
    expect(await r.run()).toEqual({ review_to_post: 0 });
    expect(r.posts()).toEqual([]);
    // No claim and no model call: a review that cannot be quoted costs nothing and is looked at again next tick.
    expect(r.db.prepare('SELECT COUNT(*) FROM content_automation_runs').pluck().get()).toBe(0);
    expect(r.model.requests).toHaveLength(0);
  });

  it('at most 2 a week', async () => {
    const r = rig();
    r.on('2026-11-08T19:00:00.000Z'); // Sunday noon: on_since is before the week begins
    // Sunday 23:00 in Phoenix is last week: outside the window, though after on_since.
    r.review({ at: '2026-11-09T06:00:00.000Z' });
    const ids = [r.review({ at: '2026-11-09T14:00:00.000Z' }), r.review({ at: '2026-11-09T15:00:00.000Z' }), r.review({ at: '2026-11-09T16:00:00.000Z' })];
    expect(await r.run()).toEqual({ review_to_post: 2 });
    // The two that arrived first are made; the third is skipped, not queued.
    expect(r.posts().map((id) => getItem(r.db, id)!.source_ref)).toEqual([String(ids[0]), String(ids[1])]);
    r.at('2026-11-12T17:00:00.000Z');
    expect(await r.run()).toEqual({ review_to_post: 0 });
    r.at('2026-11-15T20:00:00.000Z'); // Sunday of the same week
    expect(await r.run()).toEqual({ review_to_post: 0 });
    expect(r.posts()).toHaveLength(2);

    // Next week's window is open again, and the skipped review has fallen outside it for good.
    const next = r.review({ at: '2026-11-16T16:00:00.000Z' });
    r.at('2026-11-16T17:00:00.000Z');
    expect(await r.run()).toEqual({ review_to_post: 1 });
    expect(getItem(r.db, r.posts()[2]!)!.source_ref).toBe(String(next));
    expect(r.posts()).toHaveLength(3);
  });

  it('a model that is down gives the fixed caption and no error', async () => {
    const r = rig(() => {
      throw new Error('the provider is down');
    });
    r.on('2026-11-08T19:00:00.000Z');
    r.review({ at: '2026-11-09T15:00:00.000Z' });
    expect(await r.run()).toEqual({ review_to_post: 1 });
    expect(getItem(r.db, r.posts()[0]!)).toMatchObject({ body: `${FIXED}\n\n${QUOTE}`, ai: false, status: 'in_review' });
    expect(r.model.requests).toHaveLength(1);
    expect(r.db.prepare("SELECT last_error FROM content_automations WHERE key = 'review_to_post'").pluck().get()).toBeNull();
  });
});
