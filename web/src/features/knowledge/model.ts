// The Knowledge page's words, pure (FD-39): a document's status dot, its source line, when it was last read, and the
// file check before an upload. Times are read against a `now` the caller passes and shown in the practice's zone.

import { serverNow } from '../../lib/clock';
import { KNOWLEDGE_FILE_MAX_BYTES, PRACTICE_TIME_ZONE, type KnowledgeDoc, type KnowledgeSource, type KnowledgeStatus } from '@contracts';
import { practiceToday, shortDate } from '../../lib/format';

export type StatusTone = 'success' | 'accent' | 'danger' | 'muted';

export const SOURCE_LABELS: Record<KnowledgeSource, string> = {
  text: 'Pasted text',
  file: 'Text file',
  pdf: 'PDF text',
  website: 'Web page',
};

const STATUS: Record<KnowledgeStatus, { label: string; tone: StatusTone }> = {
  synced: { label: 'Synced', tone: 'success' },
  processing: { label: 'Processing', tone: 'accent' },
  out_of_date: { label: 'Out of date', tone: 'danger' },
};

/** The status dot: Off for a document the assistant may not use, else its status. */
export function statusOf(doc: Pick<KnowledgeDoc, 'enabled' | 'status'>): { label: string; tone: StatusTone } {
  return doc.enabled ? STATUS[doc.status] : { label: 'Off', tone: 'muted' };
}

/** The line under a title: the file or page name, or the source when there is none. */
export function sourceLine(doc: Pick<KnowledgeDoc, 'source' | 'source_name'>): string {
  return doc.source_name ?? SOURCE_LABELS[doc.source];
}

const HM = new Intl.DateTimeFormat('en-GB', { timeZone: PRACTICE_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "Today, 06:00", "Oct 21", "Aug 3, 2025"; "Reading…" while processing; "Never" before the first read. */
export function lastReadLabel(iso: string | null, now: Date = serverNow(), status?: KnowledgeStatus): string {
  if (status === 'processing') return 'Reading…';
  if (iso === null) return 'Never';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return 'Never';
  const day = practiceToday(at);
  const today = practiceToday(now);
  return day === today ? `Today, ${HM.format(at)}` : shortDate(day, today);
}

export const FILE_TOO_BIG = 'That file is over 200 KB. Split it into smaller documents, one topic each.';
export const FILE_WRONG_TYPE = 'Only .txt and .md files can be uploaded. For a PDF, paste its text instead.';

/** Why a file cannot be uploaded, or null: a .txt or .md file of at most 200 KB. */
export function checkFile(file: { name: string; size: number }): string | null {
  if (!/.\.(txt|md)$/i.test(file.name)) return FILE_WRONG_TYPE;
  if (file.size > KNOWLEDGE_FILE_MAX_BYTES) return FILE_TOO_BIG;
  return null;
}

/** "3 months" for 90 days: the editor's review choices. */
export const REVIEW_CHOICES: readonly { value: '90' | '180' | '365'; label: string }[] = [
  { value: '90', label: '3 months' },
  { value: '180', label: '6 months' },
  { value: '365', label: '12 months' },
];

/** FD-171: what a scan found, in one line. */
export function scanLine(r: { read: number; suggested: number; more: boolean }): string {
  if (r.read === 0) return 'No new staff replies to read.';
  const replies = `${r.read} ${r.read === 1 ? 'reply' : 'replies'}`;
  const found = r.suggested === 0 ? 'no answers worth keeping' : `${r.suggested} ${r.suggested === 1 ? 'answer' : 'answers'} to review`;
  return `Read ${replies}: ${found}.${r.more ? ' More are waiting: read again.' : ''}`;
}

/** The server's refusals of an approval, in words. */
export function pastChatProblem(code: string): string | null {
  if (code === 'personal_details') return 'Take out anything about a person first: a name, a date, a phone number, an email or a long number.';
  if (code === 'guardrail') return 'The assistant may not say this: no prices, amounts or diagnoses.';
  if (code === 'link') return 'Take out the link: an answer cannot send patients to a website.';
  if (code === 'knowledge_full') return 'Knowledge is full. Delete a document to make room.';
  return null;
}
