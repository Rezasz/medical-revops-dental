// The Review replies queue's kind (FD-70 on FD-57): Approve posts the review's stored draft as the person who clicked.
// FD-57's approve route is open to any signed-in user, so the kind itself refuses anyone who is not a named staff member.
// Imports reach neither `exceptions/approvals.ts` nor `exceptions/checks.ts` (approvals.ts imports this file).

import type { ApprovalKind } from '../exceptions/approvals.js';
import { dismissReview, postReviewReply, ReviewError, type ReviewFailure } from './post.js';
import { getReviewRow } from './store.js';

export const SIGN_IN_TO_POST = 'Sign in as yourself to post a public reply.';

// Fixed sentences: the card shows them and the row keeps them, so none carries a name or the text.
const MESSAGES: Partial<Record<ReviewFailure, string>> = {
  reply_unsafe: 'The draft breaks a public reply rule. Edit it on Reputation before posting.',
  post_in_progress: 'This reply is being posted. Try again in a minute.',
  platform_error: "The review platform didn't take the reply. Try again.",
  no_connector: 'No review platform is connected.',
  not_found: 'This review is no longer here.',
  invalid_request: 'The draft is empty or too long. Edit it on Reputation.',
};

export const reviewReplyApproval: ApprovalKind = {
  kind: 'review_reply',
  workflow_key: 'review_reply_approval',
  label: 'Review reply',
  approve_label: 'Post the reply',
  due: { hours: 24 },
  async approve(deps, ref, actor, signal) {
    if (actor.kind !== 'staff') return { ok: false, message: SIGN_IN_TO_POST };
    const row = getReviewRow(deps.db, Number(ref));
    if (!row) return { ok: false, message: MESSAGES.not_found as string };
    if (row.reply_body !== null) return { ok: true, outcome: row.reply_by === 'app' ? 'posted' : 'replied_elsewhere' };
    if (row.draft_body === null) return { ok: false, message: 'There is no draft yet. Write one on Reputation.' };
    try {
      await postReviewReply(deps, row.id, row.draft_body, actor, `approval:${row.id}`, signal);
      return { ok: true, outcome: 'posted' };
    } catch (err) {
      if (err instanceof ReviewError) return { ok: false, message: MESSAGES[err.code] ?? "The reply wasn't posted." };
      throw err;
    }
  },
  async decline(deps, ref, _why, actor) {
    const row = getReviewRow(deps.db, Number(ref));
    if (row && row.reply_body === null) dismissReview(deps.db, row.id, actor);
  },
};
