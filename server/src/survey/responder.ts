// The patient's answer to the survey (FD-84, spec §6.11), on FD-30's reply-responder seam: the engine asks each
// responder before anything else, and also while the assistant is paused. It handles a turn only when the thread has a
// survey sent less than 72 hours ago and every message of the turn reads as the same score (readScore).
//
// The answer is one guarded UPDATE `sent → answered`; if another turn won it, this one is not handled. Nothing here
// sends: the engine sends the thanks as the assistant's reply, through the gate. A score of 1 or 2 hands the thread to
// the front office (FD-29's hand_off) and leaves it open for a person. A score of 3 to 5 resolves the thread again: the
// answer reopened it (only an inbound does) and nothing else would ever close it. A dry turn (the playground, the
// suites) reads and answers but writes and hands off nothing. Logs carry the survey's id and its state.

import { runAction } from '../actions/run.js';
import type { ReplyResponder } from '../contracts.js';
import { updateConversation } from '../conversations/core.js';
import type { Actor } from '../conversations/types.js';
import type { AppDeps } from '../deps.js';
import { now as clockNow } from '../lib/clock.js';
import { readScore, SURVEY_THANKS, surveyLang } from './texts.js';

const KEY = 'survey';
const FRONT_OFFICE = 'front_office';
const SYSTEM: Actor = { kind: 'system' };
/** A survey is open to an answer this long after it was sent. */
const ANSWER_WINDOW_MS = 72 * 60 * 60_000;
/** A score at or below this is a poor one: a person follows up. */
const POOR = 2;

export function createSurveyResponder(deps: AppDeps): ReplyResponder {
  const { db, log } = deps;
  return {
    key: KEY,
    async respond(c, texts, o) {
      if (c.kind !== 'patient') return { handled: false };
      const reads = texts.map((t) => readScore(t));
      const score = reads[0];
      if (score === undefined || score === null || reads.some((s) => s !== score)) return { handled: false };

      const now = clockNow();
      const cutoff = new Date(now.getTime() - ANSWER_WINDOW_MS).toISOString();
      const survey = db
        .prepare("SELECT id FROM survey_requests WHERE conversation_id = ? AND state = 'sent' AND sent_at > ? ORDER BY sent_at DESC, id DESC LIMIT 1")
        .pluck()
        .get(c.id, cutoff) as number | undefined;
      if (survey === undefined) return { handled: false };

      const reply = SURVEY_THANKS[surveyLang(db, c.patient_id)];
      if (o.dryRun) return { handled: true, reply, detail: { survey_id: survey, dry_run: true } };

      const won = db
        .prepare("UPDATE survey_requests SET state = 'answered', score = ?, answered_at = ? WHERE id = ? AND state = 'sent' AND sent_at > ?")
        .run(score, now.toISOString(), survey, cutoff).changes;
      if (won !== 1) return { handled: false };
      log.info({ survey_id: survey, state: 'answered', conversation_id: c.id }, 'survey answered');

      if (score <= POOR) {
        const handed = await runAction(deps, c.id, 'hand_off', { team: FRONT_OFFICE, summary: `Survey answer: ${score} of 5` }, { actor: SYSTEM, dryRun: false, via: KEY });
        if (!handed.ok) log.warn({ survey_id: survey, handed_off: false }, 'survey hand-off failed');
      } else {
        updateConversation(db, c.id, { status: 'resolved' }, SYSTEM);
      }
      return { handled: true, reply, detail: { survey_id: survey, handed_off: score <= POOR } };
    },
  };
}
