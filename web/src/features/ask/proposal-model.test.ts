import type { ProposalKind, ProposalView } from '@contracts';
import { describe, expect, it } from 'vitest';
import { cardPhase, confirmLabelOf, countdownText, eyebrowOf, EXPIRED_TEXT, failureText, sendingText } from './proposal-model';

// Pure: the proposal card's rules (FD-60). The countdown takes the browser's real time as a number; nothing here reads a clock.

const NOW = Date.parse('2026-11-10T17:00:00.000Z');

const proposal = (over: Partial<ProposalView> = {}): ProposalView => ({
  id: 7,
  kind: 'text_waitlist',
  state: 'pending',
  preview: { eyebrow: 'NEEDS YOUR OK · SMS', title: 'Text 4 waitlist patients', rows: [], message: 'An earlier time opened.', confirm_label: 'Send texts', recipients: 4 },
  token: 'p1.7.x.y',
  expires_at: new Date(NOW + 600_000).toISOString(),
  outcome: null,
  error: null,
  created_at: new Date(NOW).toISOString(),
  by: null,
  ...over,
});
const bare = (kind: ProposalKind): ProposalView => proposal({ kind, preview: { eyebrow: '', title: '', rows: [], message: null, confirm_label: '', recipients: 0 } });

describe('the proposal card', () => {
  it('eyebrows and confirm labels by kind; the expiry countdown', () => {
    // The server words them; the card shows them as given.
    expect(eyebrowOf(proposal())).toBe('NEEDS YOUR OK · SMS');
    expect(confirmLabelOf(proposal())).toBe('Send texts');
    // Without the server's words, each kind still says where it acts and what its button does.
    const kinds: ProposalKind[] = ['text_waitlist', 'message', 'action', 'workflow_on', 'pause_outreach'];
    expect(kinds.map((k) => eyebrowOf(bare(k)))).toEqual(['NEEDS YOUR OK · SMS', 'NEEDS YOUR OK · MESSAGE', 'NEEDS YOUR OK · DENTRIX', 'NEEDS YOUR OK · OUTREACH', 'NEEDS YOUR OK · OUTREACH']);
    expect(kinds.map((k) => confirmLabelOf(bare(k)))).toEqual(['Send texts', 'Send', 'Confirm', 'Switch on', 'Pause outreach']);
    expect(kinds.map(sendingText)).toEqual(['Sending…', 'Sending…', 'Running…', 'Switching on…', 'Pausing…']);

    // The countdown: minutes and seconds left, by the browser's real clock.
    expect(countdownText(proposal(), NOW)).toBe('Expires in 10:00');
    expect(countdownText(proposal(), NOW + 19_000)).toBe('Expires in 9:41');
    expect(countdownText(proposal(), NOW + 599_001)).toBe('Expires in 0:00');
    expect(countdownText(proposal(), NOW + 600_000)).toBeNull();
    expect(cardPhase(proposal(), NOW + 599_999, false)).toBe('pending');
    expect(cardPhase(proposal(), NOW + 600_000, false)).toBe('expired');
    expect(EXPIRED_TEXT).toBe('Expired — ask again');
    // A tap in flight is sending; the server's state wins once it answers.
    expect(cardPhase(proposal(), NOW, true)).toBe('sending');
    expect(cardPhase(proposal({ state: 'running' }), NOW, false)).toBe('sending');
    for (const state of ['done', 'failed', 'declined', 'expired'] as const) expect(cardPhase(proposal({ state }), NOW + 10 * 600_000, false)).toBe(state);

    // A failure is said in a sentence from its code; never the code's own text beyond that.
    expect(failureText('preview_stale')).toBe('The count changed. Ask again for a fresh count.');
    expect(failureText('used')).toBe('This was already decided.');
    expect(failureText('expired')).toBe(EXPIRED_TEXT);
    expect(failureText('opted_out')).toBe("It didn't run (opted_out). Ask again if it still needs doing.");
  });
});
