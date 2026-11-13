import type { ReputationSummary } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import {
  createLatest,
  deltaText,
  filterOptions,
  greetNameOf,
  heroLine,
  hitSpans,
  kpiTiles,
  mobileSummaryLine,
  postErrorText,
  queryFromSearch,
  regenerateErrorText,
  relativeTime,
  searchFromQuery,
  sortTabs,
  unsafeHits,
} from './model';
import { REPUTATION_TABS } from './tabs';

const summary = (o: Partial<ReputationSummary> = {}): ReputationSummary => ({
  connector: true,
  average: 4.7,
  total: 799,
  new_this_month: 38,
  replied_24h_pct: 33,
  needs_reply: 41,
  platforms: [
    { key: 'google', name: 'Google', rating: 4.9, count: 412, synced_at: '2026-11-13T10:00:00.000Z' },
    { key: 'facebook', name: 'Facebook', rating: 4.8, count: 201, synced_at: '2026-11-13T10:00:00.000Z' },
    { key: 'yelp', name: 'Yelp', rating: 4.4, count: 120, synced_at: '2026-11-13T10:00:00.000Z' },
    { key: 'zocdoc', name: 'Zocdoc', rating: 4.7, count: 66, synced_at: '2026-11-13T10:00:00.000Z' },
  ],
  topics: [],
  ...o,
});

describe('reputation model', () => {
  it('KPI and mobile summary lines', () => {
    expect(kpiTiles(summary()).map((t) => [t.label, t.text])).toEqual([
      ['Average rating', '4.7★'],
      ['Reviews · all platforms', '799'],
      ['New this month', '38'],
      ['Replied in 24 h', '33%'],
    ]);
    // Each tile tweens a whole number: the average in tenths.
    expect(kpiTiles(summary()).map((t) => t.value)).toEqual([47, 799, 38, 33]);
    // A null reads "—" and does not tween.
    const empty = kpiTiles(summary({ average: null, replied_24h_pct: null }));
    expect(empty.map((t) => t.text)).toEqual(['—', '799', '38', '—']);
    expect(empty[0]?.value).toBeNull();
    expect(empty[3]?.value).toBeNull();
    // 5.0 keeps its tenth.
    expect(kpiTiles(summary({ average: 5 }))[0]?.text).toBe('5.0★');

    expect(heroLine(summary())).toBe('4.7★ across 4 platforms');
    expect(heroLine(summary({ platforms: summary().platforms.slice(0, 1) }))).toBe('4.7★ across 1 platform');
    expect(heroLine(summary({ average: null, platforms: [] }))).toBe('—★ across 0 platforms');
    expect(mobileSummaryLine(summary())).toBe('4.7★ · 799 reviews · 4 platforms · 41 need a reply');
    expect(mobileSummaryLine(summary({ average: null, total: 1, needs_reply: 0, platforms: summary().platforms.slice(0, 1) }))).toBe(
      '—★ · 1 review · 1 platform · 0 need a reply',
    );

    expect(filterOptions(41)).toEqual([
      { value: 'all', label: 'All' },
      { value: 'needs_reply', label: 'Needs reply · 41' },
      { value: 'low', label: '1–3★' },
      { value: 'replied', label: 'Replied' },
    ]);
    expect(deltaText(12)).toEqual({ text: '▲ 12', tone: 'up' });
    expect(deltaText(-3)).toEqual({ text: '▼ 3', tone: 'down' });
    expect(deltaText(0)).toEqual({ text: '0', tone: 'flat' });
  });

  it('tabs sort by order', () => {
    const tabs = [
      { key: 'platforms', order: 30, roles: ['admin'] as const },
      { key: 'reviews', order: 10, roles: ['admin', 'staff'] as const },
      { key: 'requests', order: 20, roles: ['admin', 'staff'] as const },
    ];
    expect(sortTabs(tabs, 'admin').map((t) => t.key)).toEqual(['reviews', 'requests', 'platforms']);
    expect(sortTabs(tabs, 'staff').map((t) => t.key)).toEqual(['reviews', 'requests']);
    // The list itself is left as it is (a union file's lines keep their order).
    expect(tabs.map((t) => t.key)).toEqual(['platforms', 'reviews', 'requests']);
    // FD-70's tab is Reviews, at 10, for both roles; FD-71 adds Requests at 20 and Platforms at 30.
    expect(sortTabs(REPUTATION_TABS, 'staff')[0]).toMatchObject({ key: 'reviews', label: 'Reviews', order: 10 });
    expect(sortTabs(REPUTATION_TABS, 'admin')[0]?.key).toBe('reviews');
  });

  it('filters round-trip through the query', () => {
    expect(queryFromSearch(new URLSearchParams(''))).toEqual({ filter: 'all', platform: null });
    // Today's Reply to reviews opens on Needs reply.
    expect(queryFromSearch(new URLSearchParams('filter=needs_reply'))).toEqual({ filter: 'needs_reply', platform: null });
    for (const q of [
      { filter: 'all', platform: null },
      { filter: 'needs_reply', platform: null },
      { filter: 'low', platform: 'yelp' },
      { filter: 'replied', platform: 'google' },
      { filter: 'all', platform: 'zocdoc' },
    ] as const) {
      expect(queryFromSearch(new URLSearchParams(searchFromQuery(q))), JSON.stringify(q)).toEqual(q);
    }
    expect(searchFromQuery({ filter: 'all', platform: null })).toBe('');
    expect(searchFromQuery({ filter: 'low', platform: 'yelp' })).toBe('?filter=low&platform=yelp');
    // Anything the server would refuse falls back to its default instead of reaching the API.
    expect(queryFromSearch(new URLSearchParams('filter=bogus&platform=myspace'))).toEqual({ filter: 'all', platform: null });
    // Other keys on the URL are not the filters' business.
    expect(queryFromSearch(new URLSearchParams('filter=low&tab=x'))).toEqual({ filter: 'low', platform: null });
  });

  it('a stale check answer never replaces a newer one', () => {
    // Out of order: the newer answer lands first, and the older one is dropped when it arrives.
    const a = createLatest();
    const first = a.issue();
    const second = a.issue();
    expect(a.accept(second)).toBe(true);
    expect(a.accept(first)).toBe(false);
    // In order: each is taken, the newer last.
    const b = createLatest();
    const one = b.issue();
    const two = b.issue();
    expect(b.accept(one)).toBe(true);
    expect(b.accept(two)).toBe(true);
    // An answer is taken once.
    expect(b.accept(two)).toBe(false);
    // A later request still wins after a dropped one.
    const three = b.issue();
    expect(b.accept(three)).toBe(true);
  });

  it('each hit is underlined where its folded match falls in the typed text', () => {
    const text = 'Thanks Jen! We hope YOUR  Crown feels great, see you March 3.';
    const spans = hitSpans(text, [
      { key: 'treatment', label: 'Mentions treatment', match: 'crown' },
      { key: 'visit_time', label: 'Mentions when they visited', match: 'march 3' },
    ]);
    expect(spans.map((s) => s.text).join('')).toBe(text);
    expect(spans.filter((s) => s.hit).map((s) => s.text)).toEqual(['Crown', 'March 3']);
    // The folded match collapses runs of spaces and drops accents; the underline covers the typed characters.
    const folded = hitSpans('Your  appointment at the clínica', [
      { key: 'patient_relationship', label: 'Confirms they are a patient', match: 'your appointment' },
      { key: 'treatment', label: 'Mentions treatment', match: 'clinica' },
    ]);
    expect(folded.filter((s) => s.hit).map((s) => s.text)).toEqual(['Your  appointment', 'clínica']);
    // Whole words only, as the server matched them.
    expect(hitSpans('crowning moment', [{ key: 'treatment', label: 'Mentions treatment', match: 'crown' }]).some((s) => s.hit)).toBe(false);
    expect(hitSpans('no hits here', [])).toEqual([{ text: 'no hits here', hit: false }]);
    // The greeting name the server allows is the display name's first word.
    expect(greetNameOf('Jen R.')).toBe('Jen');
    expect(greetNameOf('A Google user')).toBeNull();
    expect(greetNameOf('  ')).toBeNull();
  });

  it('relative times read from the server clock', () => {
    const now = Date.parse('2026-11-13T18:00:00.000Z');
    expect(relativeTime('2026-11-13T17:59:40.000Z', now)).toBe('Just now');
    expect(relativeTime('2026-11-13T17:35:00.000Z', now)).toBe('25 min ago');
    expect(relativeTime('2026-11-13T16:00:00.000Z', now)).toBe('2 h ago');
    expect(relativeTime('2026-11-12T12:00:00.000Z', now)).toBe('Yesterday');
    expect(relativeTime('2026-11-09T12:00:00.000Z', now)).toBe('4 days ago');
    expect(relativeTime('2026-10-02T12:00:00.000Z', now)).toBe('Oct 2');
    expect(relativeTime('2025-04-18T12:00:00.000Z', now)).toBe('Apr 18, 2025');
  });

  it('each refusal of a post or a regenerate gets its fixed sentence', () => {
    expect(postErrorText(new ApiError(409, 'already_replied'))).toBe('This review already has a reply.');
    expect(postErrorText(new ApiError(409, 'post_in_progress'))).toBe('A reply to this review is being posted. Wait a moment, then reload.');
    expect(postErrorText(new ApiError(429, 'rate_limited'))).toBe('Too many tries just now. Wait a minute, then try again.');
    expect(postErrorText(new ApiError(502, 'platform_error', undefined, { error: 'platform_error', code: 'unavailable' }))).toBe(
      'The review platform did not take the reply. Nothing was posted; try again in a moment.',
    );
    expect(postErrorText(new ApiError(503, 'no_connector'))).toBe('Connect a reviews provider in Setup to post replies.');
    expect(postErrorText(new TypeError('Failed to fetch'))).toBe('The reply could not be posted. Try again.');
    expect(regenerateErrorText(new ApiError(429, 'regenerate_limit'))).toBe('This review has had 5 new drafts today. Edit this one instead.');
    expect(regenerateErrorText(new ApiError(429, 'rate_limited'))).toBe('Too many new drafts just now. Try again in a minute.');
    expect(regenerateErrorText(new ApiError(409, 'already_replied'))).toBe('This review already has a reply.');
    // A reply_unsafe answer carries its hits, which the box shows in place.
    const hits = [{ key: 'treatment', label: 'Mentions treatment', match: 'crown' }];
    expect(unsafeHits(new ApiError(400, 'reply_unsafe', undefined, { error: 'reply_unsafe', hits }))).toEqual(hits);
    expect(unsafeHits(new ApiError(409, 'already_replied'))).toBeNull();
  });
});
