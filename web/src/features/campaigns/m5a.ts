import type { ChatTrigger, ChatTriggerInput, SitePageSummary, WorkflowSummary } from '@contracts';
import { trailingRange, type NoticeRange } from '../demo/model';
import { hitWords } from '../website/booking/model';
import { percent } from '../workflows/model';

// The pure words and sums of the Campaigns SMS and Live chat tabs (plan FD-72). No clock, no network.

// ───────── SMS ─────────

/** The cadences, on ones first, then by the week's sends, highest first, then by name. */
export function smsCampaigns(ws: WorkflowSummary[]): WorkflowSummary[] {
  return ws
    .filter((w) => w.pattern === 'cadence')
    .sort((a, b) => Number(b.status === 'on') - Number(a.status === 'on') || b.results_7d.sent - a.results_7d.sent || a.name.localeCompare(b.name));
}

/**
 * The strip's sums over the on cadences. `booked` is the summary's own `booked` (goal `booked` only), never `goals`: a
 * balance cadence's payments are not bookings. `replied_pct` is null when nothing was sent.
 */
export function smsTotals(ws: WorkflowSummary[]): { on: number; sent: number; replied_pct: number | null; booked: number } {
  const on = smsCampaigns(ws).filter((w) => w.status === 'on');
  const sent = on.reduce((n, w) => n + w.results_7d.sent, 0);
  const replied = on.reduce((n, w) => n + w.results_7d.replied, 0);
  const booked = on.reduce((n, w) => n + w.results_7d.booked, 0);
  return { on: on.length, sent, replied_pct: sent > 0 ? Math.round((100 * replied) / sent) : null, booked };
}

/** "3 running · 350 sent · 31% replied · 66 booked": the booked figure in the accent colour. A missing percentage is "—". */
export function totalsStrip(t: ReturnType<typeof smsTotals>): { value: string; label: string; accent: boolean }[] {
  return [
    { value: String(t.on), label: 'running', accent: false },
    { value: String(t.sent), label: 'sent', accent: false },
    { value: t.replied_pct === null ? percent(0, 0) : `${t.replied_pct}%`, label: 'replied', accent: false },
    { value: String(t.booked), label: 'booked', accent: true },
  ];
}

// ───────── live chat ─────────

/** The delays a trigger offers, in seconds. The server takes any whole number from 0 to 120. */
export const DELAY_CHOICES: readonly number[] = [0, 5, 10, 20, 30, 60, 120];

export const delayWords = (s: number): string => (s === 0 ? 'As soon as the page opens' : `After ${s} s on page`);

export const hoursWords = (h: 'any' | 'office'): string => (h === 'office' ? 'office hours only' : 'any time');

/** "After 5 s on page · sent by the assistant · any time" */
export const triggerLine = (t: ChatTrigger): string => `${delayWords(t.delay_seconds)} · sent by the assistant · ${hoursWords(t.hours)}`;

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The month's two figures, as the card draws them (the second in the accent colour). */
export function monthParts(t: ChatTrigger): { started: string; booked: string } {
  return { started: count(t.started_month, 'chat started', 'chats started'), booked: `${t.booked_month} booked` };
}

/** "184 chats started · 52 booked this month" */
export function monthLine(t: ChatTrigger): string {
  const p = monthParts(t);
  return `${p.started} · ${p.booked} this month`;
}

/** The phone row's line: "184 chats · 52 booked". */
export const chatsLine = (t: ChatTrigger): string => `${count(t.started_month, 'chat', 'chats')} · ${t.booked_month} booked`;

export const NAME_MAX = 60;
export const MESSAGE_MAX = 160;
const DELAY_MAX = 120;

/** What the server would refuse as `invalid` (FD-69: the name and the message are trimmed first), so it never has to. */
export function triggerIssues(i: ChatTriggerInput): string[] {
  const out: string[] = [];
  const name = i.name.trim();
  const message = i.message.trim();
  if (name === '') out.push('Give the trigger a name.');
  else if (name.length > NAME_MAX) out.push(`The name can be up to ${NAME_MAX} characters.`);
  if (message === '') out.push('Write the message.');
  else if (message.length > MESSAGE_MAX) out.push(`The message can be up to ${MESSAGE_MAX} characters.`);
  if (!Number.isInteger(i.delay_seconds) || i.delay_seconds < 0 || i.delay_seconds > DELAY_MAX) out.push(`The delay is a whole number of seconds from 0 to ${DELAY_MAX}.`);
  return out;
}

/** The dialog's page choice: Every page, then each published page. A trigger's own page that is no longer published stays, marked. */
export function pageOptions(pages: SitePageSummary[], current: { id: number; path: string } | null): { value: string; label: string }[] {
  const published = pages.filter((p) => p.state !== 'unpublished').map((p) => ({ value: String(p.id), label: `${p.nav_label} (${p.path})` }));
  const kept = current !== null && !published.some((o) => o.value === String(current.id)) ? [{ value: String(current.id), label: `${current.path} (not published)` }] : [];
  return [{ value: '', label: 'Every page' }, ...published, ...kept];
}

const FIELD_WORDS: Record<string, string> = {
  name: 'the name',
  page_id: 'the page',
  message: 'the message',
  delay_seconds: 'the delay',
  hours: 'the hours',
  enabled: 'whether it is on',
};

/**
 * What a refused save shows, by the ApiError's code and message. A 422 `guardrail`'s message is the hit keys, comma-joined:
 * FD-69's words list them under the message. `invalid`'s is the fields, which are marked. Every other code is one line.
 */
export function saveError(code: string, message: string): { line: string | null; hits: string[]; fields: string[] } {
  switch (code) {
    case 'guardrail':
      return { line: null, hits: hitWords(message), fields: [] };
    case 'invalid': {
      const fields = message.split(',').map((f) => f.trim()).filter((f) => f !== '');
      return { line: `Check ${fields.map((f) => FIELD_WORDS[f] ?? f).join(', ')}.`, hits: [], fields };
    }
    case 'limit':
      return { line: 'A site can have up to 20 chat triggers.', hits: [], fields: [] };
    case 'unknown_page':
      return { line: 'That page is no longer published. Pick another.', hits: [], fields: [] };
    case 'not_found':
      return { line: 'This chat trigger was deleted. Close and refresh.', hits: [], fields: [] };
    default:
      return { line: "Couldn't save. Try again.", hits: [], fields: [] };
  }
}

/** The range the demo note counts on the SMS tab: the 7 days its strip reads. */
export const smsNoticeRange = (nowMs: number): NoticeRange => trailingRange(nowMs, 7);
