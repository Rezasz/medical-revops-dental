// @vitest-environment jsdom
// The review card's private follow-up link (FD-85's m2): a review that has a follow-up conversation links to it, and one
// without shows no link. The reviews here are replied, so the card draws no reply box and makes no request of its own.
import type { ReviewView } from '@contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reputationClient } from './api';
import { ReviewCard } from './ReviewCard';

const review = (over: Partial<ReviewView>): ReviewView => ({
  id: 7,
  platform: 'google',
  platform_name: 'Google',
  author: 'Invented Reviewer',
  rating: 2,
  body: 'Invented review words about a long wait.',
  posted_at: '2026-11-14T09:00:00.000Z',
  state: 'replied',
  low_rating: true,
  topics: [],
  draft: null,
  reply: { body: 'Invented reply.', at: '2026-11-14T10:00:00.000Z', by: 'app', staff_name: 'Invented Staff' },
  follow_up_id: null,
  linked: false,
  ...over,
});

let requests: string[] = [];

beforeEach(() => {
  requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      requests.push(url);
      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const card = (r: ReviewView) => (
  <ReviewCard review={r} client={reputationClient} canAct phone={false} topics={[]} nowMs={Date.parse('2026-11-14T12:00:00.000Z')} onChange={() => {}} onFollowUp={() => {}} />
);

describe('a review card', () => {
  it('a review with a private follow-up links to its conversation; one without shows no link', () => {
    const { unmount } = render(card(review({ follow_up_id: 41 })));
    const link = screen.getByRole('link', { name: 'View private follow-up' });
    expect(link.getAttribute('href')).toBe('/inbox/41');
    unmount();
    render(card(review({ follow_up_id: null })));
    expect(screen.queryByRole('link', { name: 'View private follow-up' })).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(requests).toEqual([]);
  });
});
