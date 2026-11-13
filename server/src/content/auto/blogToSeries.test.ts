// FD-76's blog-to-series over a real database (real approvals: the audit rows are the source), a scripted model (never the
// real one) and invented names. The clock is Monday 2026-11-09 at 10:00 in Phoenix (17:00Z).
import { afterEach, describe, expect, it } from 'vitest';
import { fakeChatModel, makeDeps, seedAgent, testEnv, type FakeChatModel, type TestDeps, type TmpDb } from '../../../test/helpers.js';
import type { ChatRequest, ContentInput } from '../../contracts.js';
import { setClockForTests } from '../../lib/clock.js';
import { runAutomations, switchAutomation } from '../automations.js';
import { approveContent } from '../approval.js';
import { createItem, getItem, submitItem } from '../store.js';

let made: { deps: TestDeps; tmp: TmpDb } | null = null;
afterEach(async () => {
  if (made) {
    await made.deps.connectors.close();
    made.tmp.cleanup();
  }
  made = null;
  setClockForTests(null);
});

const POSTS = [
  { title: 'Why gums bleed', body: 'Ever wondered why gums sometimes bleed? Our new article explains the common reasons. #oralhealth #gums #smile', visual: 'A close-up of a toothbrush' },
  { title: 'One gentle habit', body: 'A soft brush and small, gentle circles along the gumline help keep gums comfortable. #oralhealth #brushing #smile', visual: 'A soft toothbrush on a sink' },
  { title: 'Read the full article', body: 'Curious about healthy gums? Read the full article on our website. #oralhealth #gums #phoenix', visual: 'The article on a laptop' },
];
const SERIES = JSON.stringify({ posts: POSTS });
const ARTICLE: ContentInput = {
  type: 'blog_article',
  title: 'Why do gums bleed?',
  body: 'Why do gums bleed?\n\n## Common reasons\n\nPlaque along the gumline is a common reason gums feel tender. Gentle brushing and daily flossing help.\n\n## What helps\n\nA soft brush and regular check-ups.',
  visual: null,
  channels: ['website'],
  tags: [],
  featured_patient_id: null,
};

function rig(reply: (req: ChatRequest, i: number) => string = () => SERIES, env: Parameters<typeof testEnv>[0] = {}) {
  let clockMs = Date.parse('2026-11-09T17:00:00.000Z');
  setClockForTests(() => clockMs);
  const model: FakeChatModel = fakeChatModel((req, i) => ({ content: reply(req, i), tool_calls: [] }));
  made = makeDeps({ chatModel: model, env: testEnv(env) });
  const { deps } = made;
  const staff = { kind: 'staff' as const, id: seedAgent(deps.db, { first_name: 'Odo', last_name: 'Quarry' }).id };
  const signal = new AbortController().signal;
  /** An article, sent for approval and approved by the staff member at the clock's now: the audit row is the source. */
  const approved = async (over: Partial<ContentInput> = {}): Promise<number> => {
    const item = createItem(deps.db, { ...ARTICLE, ...over, source: 'manual', source_ref: null, ai: false }, staff);
    await submitItem(deps, item.id, staff, signal);
    await approveContent(deps, item.id, null, staff, signal, { closeItem: true });
    return item.id;
  };
  return {
    deps,
    db: deps.db,
    model,
    approved,
    at: (iso: string) => void (clockMs = Date.parse(iso)),
    run: (only?: string) => runAutomations(deps, new Date(clockMs), signal, only),
    posts: () => deps.db.prepare("SELECT id FROM content_items WHERE source = 'blog' ORDER BY id").pluck().all() as number[],
    lastError: () => deps.db.prepare("SELECT last_error FROM content_automations WHERE key = 'blog_to_series'").pluck().get() as string | null,
  };
}

describe('the blog to series automation', () => {
  it('an approved article makes 3 posts, once', async () => {
    const r = rig();
    // Approved before the switch-on: older than on_since, never a source.
    const old = await r.approved({ title: 'An older article' });
    r.at('2026-11-09T17:30:00.000Z');
    switchAutomation(r.db, 'blog_to_series', true, { kind: 'system' });
    r.at('2026-11-09T18:00:00.000Z');
    // After it: a blog article is a source; an approved social post is not.
    const article = await r.approved();
    await r.approved({ type: 'social_post', channels: ['instagram'], title: 'A post', body: 'A bright smile starts with a check-up. #smile' });
    expect(await r.run()).toEqual({ blog_to_series: 3 });

    const posts = r.posts().map((id) => getItem(r.db, id)!);
    expect(posts.map((p) => p.title)).toEqual(['Why gums bleed', 'One gentle habit', 'Read the full article']);
    for (const p of posts) {
      expect(p).toMatchObject({ type: 'social_post', channels: ['instagram', 'facebook'], source: 'blog', source_ref: String(article), source_label: 'From the blog', ai: true, status: 'in_review', hits: [] });
    }
    expect(posts[0]!.body).toBe(POSTS[0]!.body);
    // One model call for the article, which reached it only as data: wrapped, with the other article never in it.
    expect(r.model.requests).toHaveLength(1);
    const sent = JSON.stringify(r.model.requests[0]?.messages);
    expect(sent).toContain('<blog_article>');
    expect(sent).toContain('Plaque along the gumline');
    expect(sent).not.toContain('older article');
    expect(old).not.toBe(article);
    expect(r.db.prepare("SELECT source_ref FROM content_automation_runs WHERE automation = 'blog_to_series' ORDER BY source_ref").pluck().all()).toEqual([`blog:${article}`, `blog:${article}#2`, `blog:${article}#3`]);
    expect(r.lastError()).toBeNull();

    // Once: the next tick makes nothing and asks the model nothing.
    r.at('2026-11-09T18:05:00.000Z');
    expect(await r.run()).toEqual({ blog_to_series: 0 });
    expect(r.posts()).toHaveLength(3);
    expect(r.model.requests).toHaveLength(1);
  });

  it('no model, no posts, last_error no_model', async () => {
    const r = rig(() => SERIES, { OPENAI_API_KEY: undefined, DEEPINFRA_API_KEY: undefined });
    switchAutomation(r.db, 'blog_to_series', true, { kind: 'system' });
    r.at('2026-11-09T18:00:00.000Z');
    await r.approved();
    expect(await r.run()).toEqual({ blog_to_series: 0 });
    expect(r.posts()).toEqual([]);
    expect(r.lastError()).toBe('no_model');
    expect(r.model.requests).toHaveLength(0);
    // No claim was taken, so a key added later makes the series, and the run clears the code.
    expect(r.db.prepare('SELECT COUNT(*) FROM content_automation_runs').pluck().get()).toBe(0);
    (r.deps.env as { OPENAI_API_KEY?: string }).OPENAI_API_KEY = 'sk-test';
    r.at('2026-11-09T18:10:00.000Z');
    expect(await r.run()).toEqual({ blog_to_series: 3 });
    expect(r.lastError()).toBeNull();
  });

  it('any post with a hit makes none and claims the article, so the model is not asked again', async () => {
    const priced = JSON.stringify({ posts: [POSTS[0], { ...POSTS[1], body: 'Whitening for just $199 this month! #smile #phoenix #dentist' }, POSTS[2]] });
    const r = rig(() => priced);
    switchAutomation(r.db, 'blog_to_series', true, { kind: 'system' });
    r.at('2026-11-09T18:00:00.000Z');
    const article = await r.approved();
    expect(await r.run()).toEqual({ blog_to_series: 0 });
    expect(r.posts()).toEqual([]);
    expect(r.lastError()).toBe('content_unsafe');
    expect(r.db.prepare('SELECT source_ref, item_id FROM content_automation_runs').all()).toEqual([{ source_ref: `blog:${article}`, item_id: null }]);
    // The next tick asks the model nothing more, and that run, ending without an error, clears the code.
    r.at('2026-11-09T18:05:00.000Z');
    expect(await r.run()).toEqual({ blog_to_series: 0 });
    expect(r.model.requests).toHaveLength(1);
    expect(r.lastError()).toBeNull();
    // Nothing the model wrote is anywhere in the library.
    expect(r.db.prepare("SELECT COUNT(*) FROM content_items WHERE body LIKE '%$199%'").pluck().get()).toBe(0);
  });

  it('an answer that is not the 3 posts asked for, or a failed call, is recorded as failed', async () => {
    const answers = ['Here are your posts!', JSON.stringify({ posts: POSTS.slice(0, 2) })];
    const r = rig((_req, i) => answers[i] ?? SERIES);
    switchAutomation(r.db, 'blog_to_series', true, { kind: 'system' });
    r.at('2026-11-09T18:00:00.000Z');
    const first = await r.approved();
    expect(await r.run()).toEqual({ blog_to_series: 0 });
    expect(r.lastError()).toBe('failed');
    expect(r.posts()).toEqual([]);
    // The unusable answer is claimed: not asked again, so a model that keeps failing never starves Generate's hourly slots.
    expect(r.db.prepare('SELECT source_ref, item_id FROM content_automation_runs').all()).toEqual([{ source_ref: `blog:${first}`, item_id: null }]);

    // A model that throws is not claimed: the next tick tries again.
    const down = rig(() => {
      throw new Error('the provider is down');
    });
    switchAutomation(down.db, 'blog_to_series', true, { kind: 'system' });
    down.at('2026-11-09T18:00:00.000Z');
    await down.approved();
    expect(await down.run()).toEqual({ blog_to_series: 0 });
    expect(down.lastError()).toBe('failed');
    expect(down.db.prepare('SELECT COUNT(*) FROM content_automation_runs').pluck().get()).toBe(0);
  });
});
