// Email threading for a reply (RFC 5322 In-Reply-To and References): a reply joins the patient's own thread in their
// mail client. Built from the inbound emails the conversation holds; their provider id is their Message-ID.
// The subject and the ids come from the sender and go into the reply's headers, so only safe values pass: a line break
// there would start a header of the sender's choosing, and a value past the provider's limits fails every reply.

import type { Db } from '../db/core.js';
import { getPracticeProfile } from '../practice/profile.js';

const MAX_REFERENCES = 10;
/** The provider's limit on a subject. */
const MAX_SUBJECT = 200;
/** Any run of reply prefixes ("Re: RE: re:"), so a reply never reads "Re: Re: ". */
const REPLY_PREFIXES = /^(\s*re\s*:\s*)+/i;
/** CR, LF and the other control characters, and the Unicode line and paragraph separators. */
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
/** One bracketed token, as a Message-ID is written; within the provider's 300-character limit. Controls are refused too. */
const MESSAGE_ID = /^<[^<>\s\u0000-\u001F\u007F-\u009F]{1,298}>$/;

function topicOf(subject: string | null | undefined): string {
  return (subject ?? '').replace(CONTROL_CHARS, ' ').replace(REPLY_PREFIXES, '').replace(/\s+/g, ' ').trim();
}

/** One line, as a topic is: control characters and line separators become spaces, runs of spaces one. */
function oneLine(text: string): string {
  return text.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
}

/** Within MAX_SUBJECT, never ending in half of a surrogate pair. */
function capped(subject: string): string {
  let out = subject.slice(0, MAX_SUBJECT);
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return out.trimEnd();
}

export function emailThreadFor(db: Db, conversationId: number): { subject: string; in_reply_to: string | null; references: string[] } {
  const rows = db
    .prepare(
      `SELECT provider_message_id AS message_id, subject FROM conversation_messages
       WHERE conversation_id = ? AND direction = 'in' AND kind = 'message' AND provider_message_id IS NOT NULL
       ORDER BY id DESC LIMIT ?`,
    )
    .all(conversationId, MAX_REFERENCES) as { message_id: string; subject: string | null }[];
  const last = rows[0];
  const topic = topicOf(last?.subject);
  const usable = (id: string | undefined): id is string => id !== undefined && MESSAGE_ID.test(id);
  return {
    // The practice name has no length limit and may hold a line break, so the fallback is cleaned and capped as a reply's is.
    subject: capped(topic ? `Re: ${topic}` : oneLine(`Message from ${getPracticeProfile(db).name}`)),
    in_reply_to: usable(last?.message_id) ? last.message_id : null,
    references: rows.map((r) => r.message_id).filter(usable).reverse(),
  };
}
