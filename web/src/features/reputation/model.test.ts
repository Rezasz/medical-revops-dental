import type { PlatformView, ReputationSummary, ReviewLinkSettings } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import {
  reputationNoticeRange,
  bubbleParts,
  createLatest,
  deltaText,
  filterOptions,
  greetNameOf,
  heroLine,
  hitSpans,
  kpiTiles,
  linkChoices,
  mobileSummaryLine,
  platformLines,
  postErrorText,
  queryFromSearch,
  regenerateErrorText,
  relativeTime,
  requestsErrorText,
  requestTiles,
  searchFromQuery,
  sortTabs,
  statusPill,
  toggleLink,
  unsafeHits,
  LOW_RATING_LINE,
  REQUESTS_HERO,
  ROTATE_CAPTION,
  SAME_LINK_COPY,
  SAME_LINK_TITLE,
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

  it('the preview fills an invented name and the first link', () => {
    const url = 'https://reviews.example.com/google/atlantic-dental/write';
    const sms = `Hi Alex, thank you for visiting Atlantic Dental today. If you have a minute, a review helps others find us: ${url} Or just reply to this message to tell us privately how we did. Reply STOP to opt out.`;
    // The bubble is the server's filled text cut at the link, which is the only part styled as one.
    expect(bubbleParts(sms, url)).toEqual([
      { text: 'Hi Alex, thank you for visiting Atlantic Dental today. If you have a minute, a review helps others find us: ', link: false },
      { text: url, link: true },
      { text: ' Or just reply to this message to tell us privately how we did. Reply STOP to opt out.', link: false },
    ]);
    // A link at the very end, or one the text does not hold, leaves no empty part.
    expect(bubbleParts(`Visit ${url}`, url)).toEqual([
      { text: 'Visit ', link: false },
      { text: url, link: true },
    ]);
    expect(bubbleParts('No link here.', url)).toEqual([{ text: 'No link here.', link: false }]);
    expect(bubbleParts('No link here.', null)).toEqual([{ text: 'No link here.', link: false }]);
    // With no link given, the first web link in the text is it.
    expect(bubbleParts(sms, null)).toEqual(bubbleParts(sms, url));
    expect(bubbleParts('', null)).toEqual([]);
  });

  it('platform card lines', () => {
    const now = Date.parse('2026-11-13T18:00:00.000Z');
    const platform = (o: Partial<PlatformView>): PlatformView => ({
      key: 'google',
      name: 'Google',
      connected: true,
      rating: 4.9,
      count: 520,
      synced_at: '2026-11-13T17:35:00.000Z',
      public_url: 'https://reviews.example.com/google/atlantic-dental',
      review_url: 'https://reviews.example.com/google/atlantic-dental/write',
      linked: true,
      ...o,
    });
    expect(platformLines(platform({}), now)).toEqual({ connected: true, stats: '4.9★ · 520 reviews', synced: 'Synced 25 min ago', status: null });
    expect(platformLines(platform({ rating: 5, count: 1, synced_at: '2026-11-13T17:59:50.000Z' }), now)).toEqual({ connected: true, stats: '5.0★ · 1 review', synced: 'Synced just now', status: null });
    expect(platformLines(platform({ rating: null, count: 0, synced_at: '2026-11-12T10:00:00.000Z' }), now)).toEqual({ connected: true, stats: '—★ · 0 reviews', synced: 'Synced yesterday', status: null });
    expect(platformLines(platform({ synced_at: '2026-10-02T12:00:00.000Z' }), now).synced).toBe('Synced Oct 2');
    expect(platformLines(platform({ synced_at: null }), now).synced).toBe('Not synced yet');
    // Not connected: nothing but the words, whatever the mirror still holds.
    expect(platformLines(platform({ connected: false }), now)).toEqual({ connected: false, stats: null, synced: null, status: 'Not connected' });
  });

  it('link choices offer connected platforms with a review link, one to three of them', () => {
    const p = (key: PlatformView['key'], o: Partial<PlatformView> = {}): PlatformView => ({
      key,
      name: key,
      connected: true,
      rating: 4.5,
      count: 10,
      synced_at: '2026-11-13T17:35:00.000Z',
      public_url: null,
      review_url: `https://reviews.example.com/${key}/write`,
      linked: false,
      ...o,
    });
    const platforms = [p('google'), p('facebook'), p('yelp'), p('healthgrades'), p('zocdoc', { connected: false }), p('ratemds', { review_url: null })];
    const links = (keys: PlatformView['key'][], rotate = false): ReviewLinkSettings => ({ platforms: keys, rotate });
    // Disconnected platforms and ones with no review link are not offered.
    expect(linkChoices(platforms, links(['google'])).map((c) => [c.key, c.selected, c.disabled])).toEqual([
      ['google', true, true],
      ['facebook', false, false],
      ['yelp', false, false],
      ['healthgrades', false, false],
    ]);
    // The last one picked cannot be cleared; at three, the others wait.
    expect(linkChoices(platforms, links(['google', 'yelp', 'facebook'])).map((c) => [c.key, c.selected, c.disabled])).toEqual([
      ['google', true, false],
      ['facebook', true, false],
      ['yelp', true, false],
      ['healthgrades', false, true],
    ]);
    expect(toggleLink(links(['google'], true), 'yelp')).toEqual(links(['google', 'yelp'], true));
    expect(toggleLink(links(['google', 'yelp']), 'google')).toEqual(links(['yelp']));
    expect(toggleLink(links(['google']), 'google')).toBeNull();
    expect(toggleLink(links(['google', 'yelp', 'facebook']), 'healthgrades')).toBeNull();
    // A saved platform that is no longer offered still counts toward the three, and can be cleared.
    expect(toggleLink(links(['zocdoc', 'google', 'yelp']), 'zocdoc')).toEqual(links(['google', 'yelp']));
  });

  it('the tiles, the status pill and the refusals have fixed words', () => {
    expect(requestTiles({ sent_30d: 41, replied_30d: 6, new_reviews_since_on: 3 })).toEqual([
      { label: 'Sent (30 days)', text: '41' },
      { label: 'Private replies (30 days)', text: '6' },
      { label: 'New reviews since on', text: '3' },
    ]);
    expect(requestTiles({ sent_30d: 0, replied_30d: 0, new_reviews_since_on: null }).map((t) => t.text)).toEqual(['0', '0', '—']);
    expect(statusPill('on')).toEqual({ label: 'On', tone: 'success' });
    expect(statusPill('off')).toEqual({ label: 'Off', tone: 'muted' });
    expect(statusPill('archived')).toEqual({ label: 'Archived', tone: 'muted' });
    expect(statusPill('missing')).toEqual({ label: 'Not set up', tone: 'muted' });
    expect(requestsErrorText(new ApiError(409, 'platform_in_use'))).toBe('This is the only platform the review requests link to, and they are on. Switch them off or pick another link first.');
    expect(requestsErrorText(new ApiError(409, 'no_connector'))).toBe('Connect a reviews provider in Setup to manage platforms.');
    expect(requestsErrorText(new ApiError(502, 'platform_error', undefined, { error: 'platform_error', code: 'unavailable' }))).toBe('The review platform did not take the change. Try again in a moment.');
    expect(requestsErrorText(new ApiError(400, 'platform_unavailable'))).toBe('That platform is no longer connected with a review link. Reload and pick another.');
    expect(requestsErrorText(new ApiError(403, 'forbidden'))).toBe('Only an admin can do this.');
    expect(requestsErrorText(new TypeError('Failed to fetch'))).toBe('That did not work. Try again.');
  });

  it("keeps the Requests tab's words as the plan has them", () => {
    // Typed here from the plan's FD-71 section, never from model.ts.
    expect(REQUESTS_HERO).toBe('Ask every patient the same way.');
    expect(SAME_LINK_TITLE).toBe('Same link for everyone');
    expect(SAME_LINK_COPY).toBe('Every patient gets the same message and the same public link. Anyone can reply privately instead. No one is filtered by how they might rate us.');
    expect(ROTATE_CAPTION).toBe('Rotates by send order — never by rating or by who the patient is.');
    expect(LOW_RATING_LINE).toBe('Low ratings always alert the office manager.');
  });
});

describe('the demo note on Reputation', () => {
  it("counts the summary's 30 days, up to now", () => {
    expect(reputationNoticeRange(Date.parse('2026-11-10T17:00:00.000Z'))).toEqual({ from: '2026-10-11T17:00:00.000Z', to: '2026-11-10T17:00:00.000Z' });
  });
});
