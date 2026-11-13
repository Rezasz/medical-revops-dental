// The proposal card's rules (plan FD-60), pure. The server words the card (eyebrow, title, rows, message, button); these
// say what it shows around them: the countdown, the state, and a failure's sentence.
//
// The countdown compares `expires_at` with the browser's real clock (`nowMs`, from `useBrowserNow`), never
// `serverNowMs()`: the server writes `expires_ms` from `realNowMs()`, while demo time moves `serverNowMs()`. It is the
// same exception as the PIN lock in FD-126's table.

import type { ProposalKind, ProposalView } from '@contracts';

export type CardPhase = 'pending' | 'sending' | 'done' | 'failed' | 'declined' | 'expired';

export const EXPIRED_TEXT = 'Expired — ask again';
export const DECLINED_TEXT = 'Cancelled. Nothing was sent.';

const WHERE: Record<ProposalKind, string> = { text_waitlist: 'SMS', message: 'MESSAGE', action: 'DENTRIX', workflow_on: 'OUTREACH', pause_outreach: 'OUTREACH' };
const CONFIRM: Record<ProposalKind, string> = { text_waitlist: 'Send texts', message: 'Send', action: 'Confirm', workflow_on: 'Switch on', pause_outreach: 'Pause outreach' };
const SENDING: Record<ProposalKind, string> = { text_waitlist: 'Sending…', message: 'Sending…', action: 'Running…', workflow_on: 'Switching on…', pause_outreach: 'Pausing…' };

export const eyebrowOf = (p: ProposalView): string => p.preview.eyebrow || `NEEDS YOUR OK · ${WHERE[p.kind]}`;
export const confirmLabelOf = (p: ProposalView): string => p.preview.confirm_label || CONFIRM[p.kind];
export const sendingText = (kind: ProposalKind): string => SENDING[kind];

const leftMs = (p: ProposalView, nowMs: number): number => Date.parse(p.expires_at) - nowMs;

/** "Expires in 9:41", or null once it has expired. */
export function countdownText(p: ProposalView, nowMs: number): string | null {
  const left = leftMs(p, nowMs);
  if (left <= 0) return null;
  const s = Math.floor(left / 1000);
  return `Expires in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** What the card shows: a tap in flight is sending; a pending card past its time is expired; else the server's state. */
export function cardPhase(p: ProposalView, nowMs: number, sending: boolean): CardPhase {
  if (sending || p.state === 'running') return 'sending';
  if (p.state === 'pending') return leftMs(p, nowMs) > 0 ? 'pending' : 'expired';
  return p.state;
}

const FAILURES: Record<string, string> = {
  preview_stale: 'The count changed. Ask again for a fresh count.',
  preview_required: 'The count changed. Ask again for a fresh count.',
  field_unavailable: "Some of its fields can't be filled yet.",
  used: 'This was already decided.',
  expired: EXPIRED_TEXT,
  invalid_token: 'This card no longer matches. Ask again.',
  not_yours: 'Only the person who asked can approve this.',
  not_allowed: "You can't approve this change.",
  not_found: 'This proposal is gone. Ask again.',
  already_paused: 'Outreach is already paused.',
  already_on: 'It is already on.',
};

/** A failure's sentence, from its code alone. */
export const failureText = (code: string): string => (Object.hasOwn(FAILURES, code) ? (FAILURES[code] as string) : `It didn't run (${code}). Ask again if it still needs doing.`);
