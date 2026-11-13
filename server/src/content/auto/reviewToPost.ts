// "When a 5★ review arrives → social post" (FD-76, spec §6.9): one social post on Instagram and Facebook per 5★ review
// posted after the automation was switched on, at most 2 a practice week (Monday to Sunday), the first to arrive first;
// the rest are skipped for good, since next week they fall outside the window. The caption is the model's when it is
// clean and the fixed one otherwise; the quote and its anonymous attribution are the code's (FD-75's quotableExcerpt and
// quoteBlock). No item is ever made with a hit: every text is checked before the claim. Logs carry review ids only.

import { PRACTICE_TIME_ZONE } from '../../contracts.js';
import type { Actor } from '../../exceptions/types.js';
import { REVIEW_PLATFORM_NAMES } from '../../integrations/contracts/reviews.js';
import { addDays, localParts, zonedInstant } from '../../lib/time.js';
import { llmKeySet } from '../../llm/index.js';
import { reviewsFor } from '../../reputation/store.js';
import type { ContentAutomation } from '../automations.js';
import { quotableExcerpt, quoteBlock } from '../check.js';
import { checkedText, ContentError, hitsFor, staffNamesOf } from '../core.js';
import { weekOf } from '../calendar.js';
import { draftWithModel, type ModelDraft } from '../generate.js';
import { createItem } from '../store.js';

const SYSTEM: Actor = { kind: 'system' };
const PER_WEEK = 2;
const FIXED_CAPTION = 'Words like these are why we do what we do. Thank you for sharing.';
const FIXED_TITLE = 'Kind words from a patient';
const FIXED_VISUAL = "A warm, welcoming photo of the practice's front desk or waiting room, with no real person in it";
const BRIEF = 'A short, warm thank-you caption for a 5-star patient review, which the practice will quote below it.';

export const reviewToPost: ContentAutomation = {
  key: 'review_to_post',
  label: '5★ review to post',
  trigger: 'When a 5★ review arrives → social post',
  order: 10,
  async run(deps, ctx, signal) {
    const { db } = deps;
    const monday = weekOf(localParts(ctx.now, PRACTICE_TIME_ZONE).date);
    const weekStart = zonedInstant(monday, '00:00', PRACTICE_TIME_ZONE).toISOString();
    const weekEnd = zonedInstant(addDays(monday, 7), '00:00', PRACTICE_TIME_ZONE).toISOString();
    // This automation's claims for reviews posted this week: the cap's count.
    let room =
      PER_WEEK -
      (db
        .prepare(
          `SELECT COUNT(*) FROM content_automation_runs r JOIN reviews v ON r.source_ref = 'review:' || v.id
           WHERE r.automation = 'review_to_post' AND v.posted_at >= ? AND v.posted_at < ?`,
        )
        .pluck()
        .get(weekStart, weekEnd) as number);
    if (room <= 0) return ctx.made();
    // The later of on_since and this week's Monday 00:00; reviewsFor reads strictly after, newest first: oldest first here.
    const after = ctx.on_since > weekStart ? ctx.on_since : weekStart;
    const reviews = reviewsFor(db, { posted_after: after, min_rating: 5 }).reverse();
    const staff = staffNamesOf(db);
    for (const review of reviews) {
      if (room <= 0 || signal.aborted) break;
      if (review.posted_at >= weekEnd) continue;
      const ref = `review:${review.id}`;
      if (ctx.claimed(ref)) continue;
      const excerpt = quotableExcerpt(review.body, staff, review.author);
      if (excerpt === null) continue;
      const block = quoteBlock(excerpt, REVIEW_PLATFORM_NAMES[review.platform]);
      const fixed: ModelDraft = { title: FIXED_TITLE, body: `${FIXED_CAPTION}\n\n${block}`, visual: FIXED_VISUAL };
      // The fixed text is checked first: a quote that would hit even with it is no source, and costs no model call.
      if (hitsFor(db, checkedText(fixed), null).length > 0) continue;
      let draft = fixed;
      let ai = false;
      if (llmKeySet(deps)) {
        try {
          const [written] = (await draftWithModel(deps, { brief: BRIEF, channels: ['instagram', 'facebook'], quote: { excerpt, block } }, signal)) ?? [];
          if (written && hitsFor(db, checkedText(written), null).length === 0) {
            draft = written;
            ai = true;
          }
        } catch (err) {
          // A refused slot (generate_limit) or a failed call is not an error of the run: the fixed caption serves.
          if (signal.aborted) break;
          deps.log.warn({ automation: 'review_to_post', review: review.id, err_class: err instanceof Error ? err.name : 'unknown', code: err instanceof ContentError ? err.code : null }, 'content automation model unavailable');
        }
      }
      const item = ctx.claim(ref, () =>
        createItem(db, { type: 'social_post', title: draft.title, body: draft.body, visual: draft.visual, channels: ['instagram', 'facebook'], tags: [], featured_patient_id: null, source: 'review', source_ref: String(review.id), ai }, SYSTEM),
      );
      if (item) {
        room -= 1;
        await ctx.submit(item);
      }
    }
    return ctx.made();
  },
};
