// Play the night, the pure parts (FD-48): what the panel says, where each pip sits on the strip, the counter line.
// Times are read on the practice clock, like the rest of the app, so demo time moves them.

import { PRACTICE_TIME_ZONE, type NightBlock, type NightPipKind, type NightView } from '@contracts';

/** The strip's order, top lane to bottom, so two pips of one step never sit on each other. */
export const PIP_KINDS: readonly NightPipKind[] = ['sent', 'reply', 'booked', 'handoff', 'opt_out', 'job'];

/** The token each kind is drawn in (styles.css); the stylesheet maps the same names to its classes. */
export const PIP_TONES: Record<NightPipKind, 'accent' | 'accent-2' | 'success' | 'warning' | 'danger' | 'muted'> = {
  sent: 'accent',
  reply: 'accent-2',
  booked: 'success',
  handoff: 'warning',
  opt_out: 'danger',
  job: 'muted',
};

/** How often the panel asks again while a night runs. */
export const POLL_MS = 2000;

/** Each block as a sentence. The server answers the first block that holds, in its own order. */
export const BLOCK_SENTENCES: Record<NightBlock, string> = {
  no_llm: 'Play the night needs a language model key. It never runs on a scripted model.',
  no_mocks: 'Play the night needs the demo systems to be connected.',
  running: 'A night is already playing.',
  history_running: 'Demo history is being written. Play the night when it is done.',
  reset_running: 'The demo is being reset. Try again when it finishes.',
  outreach_paused: 'Outreach is paused. Resume it before playing the night.',
  demo_time_limit: 'Demo time is near 30 days ahead. Reset the demo first.',
};

export function blockSentence(block: NightBlock): string {
  return BLOCK_SENTENCES[block];
}

const clock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-US', { timeZone: PRACTICE_TIME_ZONE, hour: 'numeric', minute: '2-digit' });
const day = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-US', { timeZone: PRACTICE_TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric' });

/** "4:30 PM", the demo clock in the strip. */
export function clockLabel(iso: string): string {
  return clock(iso);
}

/** The confirm: where demo time jumps to and where it runs to (always 7:00 AM). */
export function confirmText(from: string, to: string): string {
  return `Play the night? Demo time jumps to ${day(from)}, ${clock(from)} and runs to ${day(to)}, ${clock(to)}. Messages go to the demo systems only. Only Reset demo undoes it.`;
}

/** 0 at dusk (the night's start) to 1 at dawn (its end); a time outside the night sits at the nearest end. */
export function positionOf(at: string, from: string, to: string): number {
  const span = Date.parse(to) - Date.parse(from);
  if (!(span > 0)) return 0;
  return Math.min(1, Math.max(0, (Date.parse(at) - Date.parse(from)) / span));
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One kind of count as words, with its number; the pip's tooltip and the counter line share them. */
export function countWords(kind: NightPipKind, n: number): string {
  switch (kind) {
    case 'sent':
      return plural(n, 'text sent', 'texts sent');
    case 'reply':
      return plural(n, 'reply', 'replies');
    case 'booked':
      return `${n} booked`;
    case 'handoff':
      return `${n} handed to staff`;
    case 'opt_out':
      return `${n} opted out`;
    case 'job':
      return plural(n, 'job ran', 'jobs ran');
  }
}

/** "42 texts sent · 7 replies · 4 booked · 1 handed to staff · 1 opted out"; a kind with none is left out. */
export function counterLine(counts: NightView['counts']): string {
  return PIP_KINDS.filter((k) => k !== 'job' && counts[k] > 0)
    .map((k) => countWords(k, counts[k]))
    .join(' · ');
}

/** "11:15 PM · 2 replies" */
export function pipTitle(pip: NightView['pips'][number]): string {
  return `${clock(pip.at)} · ${countWords(pip.kind, pip.n)}`;
}

export interface PipDot {
  key: string;
  kind: NightPipKind;
  /** 0 to 1 along the band */
  x: number;
  /** the lane, 0 on top */
  lane: number;
  title: string;
}

export function pipDots(night: NightView): PipDot[] {
  return night.pips.map((p, i) => ({
    key: `${i}-${p.at}-${p.kind}`,
    kind: p.kind,
    x: positionOf(p.at, night.from, night.to),
    lane: PIP_KINDS.indexOf(p.kind),
    title: pipTitle(p),
  }));
}

/** Error classes the server saves, in words. Anything else reads as a plain failure. */
export function failureReason(error: string | null): string {
  if (error === 'NightTimeout') return 'It ran past its 20 minute limit.';
  if (error === 'MocksAdminError') return 'The demo systems did not answer.';
  return 'Something unexpected went wrong.';
}

/** The sentence a night that has stopped ends on; null while it runs. */
export function endLine(night: NightView): string | null {
  switch (night.state) {
    case 'running':
      return null;
    case 'done':
      return 'Good morning. The night is over.';
    case 'failed':
      return `The night stopped at ${clock(night.at)}. ${failureReason(night.error)}`;
    case 'interrupted':
      return `The night was interrupted at ${clock(night.at)}. Play it again to carry on.`;
  }
}

/** Whether the panel keeps asking: only while the server says a night runs. */
export function shouldPoll(night: NightView | null): boolean {
  return night?.state === 'running';
}
