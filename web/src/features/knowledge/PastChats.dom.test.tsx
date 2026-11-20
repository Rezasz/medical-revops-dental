// @vitest-environment jsdom
// FD-171: an admin reads past chats, approves a suggestion with their own wording, is told why a refusal happened, and
// takes an approved answer back out.
import type { PastChatAnswer } from '@contracts';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import * as api from './api';
import { scanLine } from './model';
import { PastChats } from './PastChats';

vi.mock('./api', () => ({ fetchPastChats: vi.fn(), scanPastChats: vi.fn(), approvePastChat: vi.fn(), dismissPastChat: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const PARKING: PastChatAnswer = { id: 7, conversation_id: 3, state: 'suggested', question: 'Is there parking?', answer: 'Yes, behind the building.', decided_at: null };
const lists = (o: Partial<{ suggested: PastChatAnswer[]; approved: PastChatAnswer[]; ready: boolean; doc_id: number | null }> = {}) => ({
  suggested: [],
  approved: [],
  ready: true,
  doc_id: null,
  ...o,
});

describe('From past chats', () => {
  it('reads past chats, says what it found, and approves a suggestion with the edited wording', async () => {
    vi.mocked(api.fetchPastChats).mockResolvedValueOnce(lists()).mockResolvedValueOnce(lists({ suggested: [PARKING] })).mockResolvedValue(lists());
    vi.mocked(api.scanPastChats).mockResolvedValue({ read: 3, suggested: 1, skipped: 2, more: true });
    vi.mocked(api.approvePastChat).mockResolvedValue({ answer: { ...PARKING, state: 'approved' } });
    render(<PastChats />);
    fireEvent.click(await screen.findByRole('button', { name: 'Read past chats' }));
    await screen.findByText('Read 3 replies: 1 answer to review. More are waiting: read again.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer' }), { target: { value: 'Yes, free parking is behind the building.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.approvePastChat).toHaveBeenCalledWith(7, { question: 'Is there parking?', answer: 'Yes, free parking is behind the building.' }));
  });

  it('a refused approval says why and keeps the suggestion open', async () => {
    vi.mocked(api.fetchPastChats).mockResolvedValue(lists({ suggested: [PARKING] }));
    vi.mocked(api.approvePastChat).mockRejectedValue(new ApiError(400, 'personal_details'));
    render(<PastChats />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    await screen.findByText(/^Not saved: Take out anything about a person first/);
    expect(screen.getByRole('textbox', { name: 'Question' })).toBeTruthy();
    // Where it came from, so the admin can read the reply behind it; a link is refused with its own reason.
    expect(screen.getByRole('link', { name: 'See the chat it came from' }).getAttribute('href')).toBe('/inbox/3');
    vi.mocked(api.approvePastChat).mockRejectedValue(new ApiError(400, 'link'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText('Not saved: Take out the link: an answer cannot send patients to a website.');
  });

  it('an approved answer is removed only after a confirm; with no model the scan is off', async () => {
    const approved = { ...PARKING, state: 'approved' as const, decided_at: '2026-11-10T17:00:00.000Z' };
    vi.mocked(api.fetchPastChats).mockResolvedValue(lists({ approved: [approved], ready: false, doc_id: 12 }));
    vi.mocked(api.dismissPastChat).mockResolvedValue({ ok: true });
    render(<PastChats />);
    expect(await screen.findByText('Is there parking?')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Answers from past chats' }).getAttribute('href')).toBe('/assistant/knowledge/12');
    expect(screen.getByRole('button', { name: 'Read past chats' })).toHaveProperty('disabled', true);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(api.dismissPastChat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.dismissPastChat).toHaveBeenCalledWith(7));
    confirm.mockRestore();
  });
});

describe('scanLine', () => {
  it('reads nothing, nothing worth keeping, or what to review', () => {
    expect(scanLine({ read: 0, suggested: 0, more: false })).toBe('No new staff replies to read.');
    expect(scanLine({ read: 1, suggested: 0, more: false })).toBe('Read 1 reply: no answers worth keeping.');
    expect(scanLine({ read: 10, suggested: 2, more: true })).toBe('Read 10 replies: 2 answers to review. More are waiting: read again.');
  });
});
