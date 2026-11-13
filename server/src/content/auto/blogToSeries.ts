// "When a blog article is approved → 3-post social series" (FD-76, spec §6.9): a `content.approve` audit row at or after
// `on_since`, for an item of type blog_article, is the source (never `updated_at`). One model call per article, before the
// claim, writes the teaser, one tip and the "read the full article" post from the article, which reaches the model only
// inside wrapData('blog_article', …). All three must pass the content check, or none is made: the article is claimed with
// nothing made (last_error content_unsafe) so that no later tick asks the model again. With no model nothing is made and
// nothing is claimed, so a key added later makes the series (last_error no_model). Logs carry article ids only.

import type { ContentItem } from '../../contracts.js';
import type { Actor } from '../../exceptions/types.js';
import { llmKeySet } from '../../llm/index.js';
import type { ContentAutomation } from '../automations.js';
import { checkedText, hitsFor } from '../core.js';
import { draftWithModel } from '../generate.js';
import { createItem } from '../store.js';

const SYSTEM: Actor = { kind: 'system' };
const MAX_ARTICLE = 8000;
const BRIEF = [
  'Write a series of exactly 3 social posts from the blog article the practice just published.',
  'Post 1 is a short teaser that makes readers curious about the article.',
  'Post 2 shares one general tip from the article.',
  'Post 3 invites readers to read the full article on the practice\'s website, without a link or a web address.',
  'Each post is up to 600 characters and ends with 3 to 5 hashtags.',
].join(' ');

interface Source {
  id: number;
  title: string;
  body: string;
}

export const blogToSeries: ContentAutomation = {
  key: 'blog_to_series',
  label: 'Blog article to series',
  trigger: 'When a blog article is approved → 3-post social series',
  order: 20,
  async run(deps, ctx, signal) {
    const { db } = deps;
    // Each article approved since on_since, oldest first, once (an article approved, edited and approved again is one).
    const sources = db
      .prepare(
        `SELECT i.id, i.title, i.body FROM content_items i
         JOIN (SELECT CAST(target_id AS INTEGER) AS item, MIN(at) AS first_at FROM audit_log
               WHERE action = 'content.approve' AND target_kind = 'content' AND at >= ? GROUP BY target_id) a ON a.item = i.id
         WHERE i.type = 'blog_article' ORDER BY a.first_at, i.id`,
      )
      .all(ctx.on_since) as Source[];
    for (const article of sources) {
      if (signal.aborted) break;
      const ref = `blog:${article.id}`;
      if (ctx.claimed(ref)) continue;
      if (!llmKeySet(deps)) {
        ctx.note('no_model');
        break;
      }
      const drafts = await draftWithModel(
        deps,
        { brief: BRIEF, channels: ['instagram', 'facebook'], article: `${article.title}\n\n${article.body.slice(0, MAX_ARTICLE)}`, posts: 3 },
        signal,
      );
      if (drafts === null) {
        // Not the 3 posts asked for: claimed, so a model that keeps answering so never takes Generate's hourly slots.
        ctx.claim(ref, () => null);
        ctx.note('failed');
        continue;
      }
      if (drafts.some((d) => hitsFor(db, checkedText(d), null).length > 0)) {
        ctx.claim(ref, () => null);
        ctx.note('content_unsafe');
        continue;
      }
      const made: ContentItem[] = [];
      const first = ctx.claim(ref, () => {
        const items = drafts.map((d) =>
          createItem(db, { type: 'social_post', title: d.title, body: d.body, visual: d.visual, channels: ['instagram', 'facebook'], tags: [], featured_patient_id: null, source: 'blog', source_ref: String(article.id), ai: true }, SYSTEM),
        );
        items.slice(1).forEach((item, i) => ctx.alsoMade(`${ref}#${i + 2}`, item));
        made.push(...items);
        return items[0]!;
      });
      if (first) for (const item of made) await ctx.submit(item);
    }
    return ctx.made();
  },
};
