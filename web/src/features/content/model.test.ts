import type { ContentItem } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import {
  cardAction,
  contentNoticeRange,
  channelOptions,
  channelsFor,
  contentErrorText,
  contentQuery,
  contentSearch,
  isDue,
  postResults,
  sheetActions,
  sortTabs,
  statusOptions,
  statusPill,
} from './model';
import { CONTENT_TABS } from './tabs';

// Invented content; no patient here is real.
const item = (o: Partial<ContentItem> = {}): ContentItem => ({
  id: 7,
  type: 'social_post',
  title: 'Three habits for brighter smiles',
  body: 'Brush twice, floss daily, and come see us twice a year. #smile #dentist #phoenix',
  visual: 'A toothbrush and floss on a bathroom shelf',
  channels: ['instagram', 'facebook'],
  tags: [],
  status: 'drafting',
  source: 'manual',
  source_ref: null,
  source_label: 'Written by the team',
  ai: false,
  featured: null,
  scheduled_for: null,
  published_at: null,
  review_note: null,
  hits: [],
  version: 1,
  updated_at: '2026-11-13T17:00:00.000Z',
  approval_id: null,
  posts: [],
  ...o,
});
const featured = (consent: 'on_file' | 'needed' | 'requested') => ({ patient_id: 'p_0042', name: 'Wren Halloway', consent, requested_at: null, checked_at: null });

describe('content model', () => {
  it('status pills and actions per status', () => {
    // The plan's pill per status: drafting muted, needs consent warning, in review accent, approved success, scheduled
    // accent-2, published success outline.
    expect(['drafting', 'needs_consent', 'in_review', 'approved', 'scheduled', 'published'].map((s) => statusPill(s as ContentItem['status']))).toEqual([
      { label: 'Drafting', tone: 'muted' },
      { label: 'Needs consent', tone: 'warning' },
      { label: 'In review', tone: 'accent' },
      { label: 'Approved', tone: 'success' },
      { label: 'Scheduled', tone: 'accent-2' },
      { label: 'Published', tone: 'success-outline' },
    ]);

    // A card's one action, for a named staff member.
    const staff = (o: Partial<ContentItem>) => cardAction(item(o), true);
    expect(staff({ status: 'drafting' })).toEqual({ key: 'edit', label: 'Edit' });
    expect(staff({ status: 'needs_consent', featured: featured('needed') })).toEqual({ key: 'request_consent', label: 'Request consent' });
    expect(staff({ status: 'needs_consent', featured: featured('requested') })).toEqual({ key: 'check_again', label: 'Check again' });
    expect(staff({ status: 'in_review' })).toEqual({ key: 'approve', label: 'Approve' });
    // A hit is refused at approve, so the card opens the item instead of offering Approve.
    expect(staff({ status: 'in_review', hits: [{ key: 'amount', label: 'Mentions a price', match: '$99' }] })).toEqual({ key: 'edit', label: 'Edit' });
    expect(staff({ status: 'approved' })).toEqual({ key: 'schedule', label: 'Schedule' });
    expect(staff({ status: 'scheduled' })).toEqual({ key: 'edit', label: 'Edit' });
    expect(staff({ status: 'published' })).toEqual({ key: 'open', label: 'Open' });

    // Anyone else (the owner's break-glass session) gets no staff-member-only action: Check again is anyone's.
    const owner = (o: Partial<ContentItem>) => cardAction(item(o), false);
    expect(owner({ status: 'in_review' })).toEqual({ key: 'edit', label: 'Edit' });
    expect(owner({ status: 'approved' })).toEqual({ key: 'edit', label: 'Edit' });
    expect(owner({ status: 'needs_consent', featured: featured('needed') })).toEqual({ key: 'check_again', label: 'Check again' });

    // The sheet's actions follow the plan's status table.
    expect(sheetActions(item({ status: 'drafting' }), true)).toEqual(['save', 'submit', 'delete']);
    expect(sheetActions(item({ status: 'needs_consent', featured: featured('needed') }), true)).toEqual(['save', 'request_consent', 'check_again', 'delete']);
    expect(sheetActions(item({ status: 'needs_consent', featured: featured('requested') }), true)).toEqual(['save', 'check_again', 'delete']);
    // An item holding a public post, or one that may be (posting), is that post's record: no Delete. Only failed: Delete.
    const post = (state: 'posting' | 'published' | 'failed') => ({ account_id: 'acct_instagram', network: 'instagram' as const, state, url: null, error_code: null });
    expect(sheetActions(item({ status: 'drafting', posts: [post('published'), post('failed')] }), true)).toEqual(['save', 'submit']);
    expect(sheetActions(item({ status: 'needs_consent', featured: featured('requested'), posts: [post('published')] }), true)).toEqual(['save', 'check_again']);
    expect(sheetActions(item({ status: 'drafting', posts: [post('posting')] }), true)).toEqual(['save', 'submit']);
    expect(sheetActions(item({ status: 'drafting', posts: [post('failed')] }), true)).toEqual(['save', 'submit', 'delete']);
    expect(contentErrorText(new ApiError(409, 'posted'))).toBe('This item was posted on a social account, so it stays as the record of that post.');
    expect(sheetActions(item({ status: 'in_review' }), true)).toEqual(['save', 'approve', 'decline']);
    expect(sheetActions(item({ status: 'approved' }), true)).toEqual(['save', 'schedule', 'publish_now', 'mark_published']);
    expect(sheetActions(item({ status: 'scheduled' }), true)).toEqual(['save', 'unschedule', 'publish_now', 'mark_published']);
    expect(sheetActions(item({ status: 'published' }), true)).toEqual([]);
    // Without a named staff member: no approve, decline, schedule, mark published or request consent.
    expect(sheetActions(item({ status: 'in_review' }), false)).toEqual(['save']);
    expect(sheetActions(item({ status: 'approved' }), false)).toEqual(['save']);
    expect(sheetActions(item({ status: 'scheduled' }), false)).toEqual(['save']);
    expect(sheetActions(item({ status: 'needs_consent', featured: featured('needed') }), false)).toEqual(['save', 'check_again', 'delete']);

    // The status select carries the counts.
    const counts = { drafting: 3, needs_consent: 1, in_review: 2, approved: 0, scheduled: 4, published: 9 };
    expect(statusOptions(counts)).toEqual([
      { value: 'all', label: 'All statuses · 19' },
      { value: 'drafting', label: 'Drafting · 3' },
      { value: 'needs_consent', label: 'Needs consent · 1' },
      { value: 'in_review', label: 'In review · 2' },
      { value: 'approved', label: 'Approved · 0' },
      { value: 'scheduled', label: 'Scheduled · 4' },
      { value: 'published', label: 'Published · 9' },
    ]);

    // Refusals read as fixed sentences, never the server's words.
    expect(contentErrorText(new ApiError(409, 'no_model', 'Generate needs an LLM key. Write it yourself with New item.'))).toBe('Generate needs an LLM key. Write it yourself with New item.');
    expect(contentErrorText(new ApiError(409, 'stale'))).toBe('Someone else changed this item. Reload it and try again.');
    expect(contentErrorText(new ApiError(409, 'consent_recently_requested'))).toBe('This patient was asked for photo consent in the last 30 days.');
    expect(contentErrorText(new ApiError(429, 'rate_limited'))).toBe('Checked a moment ago. Try again in a minute.');
    expect(contentErrorText(new ApiError(429, 'generate_limit'))).toBe('Generate has run 20 times this hour. Try again later, or write it yourself.');
    expect(contentErrorText(new ApiError(403, 'forbidden'))).toBe('Only a named staff member can do this. Sign in as yourself.');
    expect(contentErrorText(new Error('boom'))).toBe('That did not work. Try again.');
  });

  it('tabs sort by order', () => {
    const tabs = [
      { key: 'accounts', order: 40, roles: ['admin'] as const },
      { key: 'library', order: 10, roles: ['admin', 'staff'] as const },
      { key: 'automations', order: 30, roles: ['admin', 'staff'] as const },
      { key: 'calendar', order: 20, roles: ['admin', 'staff'] as const },
    ];
    expect(sortTabs(tabs, 'admin').map((t) => t.key)).toEqual(['library', 'calendar', 'automations', 'accounts']);
    expect(sortTabs(tabs, 'staff').map((t) => t.key)).toEqual(['library', 'calendar', 'automations']);
    // The list itself is not touched.
    expect(tabs.map((t) => t.key)).toEqual(['accounts', 'library', 'automations', 'calendar']);
    // FD-75's Library (10) and FD-77's Connected accounts (40, key `accounts`, which shows the header's Connect accounts),
    // both for both roles: staff see the accounts read-only. Picked by key, so FD-76's tabs merge in beside them.
    const tab = (key: string) => CONTENT_TABS.filter((t) => t.key === key).map((t) => [t.key, t.label, t.order, [...t.roles]]);
    expect(tab('library')).toEqual([['library', 'Library', 10, ['admin', 'staff']]]);
    expect(tab('accounts')).toEqual([['accounts', 'Connected accounts', 40, ['admin', 'staff']]]);
  });

  it('channel options per type', () => {
    expect(channelOptions('social_post').map((o) => o.value)).toEqual(['instagram', 'facebook', 'google_business', 'youtube', 'tiktok', 'linkedin', 'x', 'pinterest', 'nextdoor']);
    expect(channelOptions('video_script').map((o) => o.value)).toEqual(['youtube', 'tiktok', 'instagram', 'facebook']);
    expect(channelOptions('blog_article')).toEqual([{ value: 'website', label: 'Website' }]);
    expect(channelOptions('ad_creative')).toEqual([{ value: 'ads', label: 'Ads' }]);
    expect(channelOptions('email_newsletter')).toEqual([{ value: 'email', label: 'Email' }]);
    expect(channelOptions('social_post').find((o) => o.value === 'google_business')?.label).toBe('Google Business');

    // A change of type keeps the channels the new type allows, and falls back to its first when none is left.
    expect(channelsFor('video_script', ['instagram', 'linkedin', 'youtube'])).toEqual(['instagram', 'youtube']);
    expect(channelsFor('blog_article', ['instagram'])).toEqual(['website']);
    expect(channelsFor('social_post', [])).toEqual(['instagram']);
    // At most 6, as the server allows.
    expect(channelsFor('social_post', ['instagram', 'facebook', 'google_business', 'youtube', 'tiktok', 'linkedin', 'x'])).toHaveLength(6);
  });

  it('a query string opens the library filtered, an item, or Generate prefilled', () => {
    const q = (s: string) => contentQuery(new URLSearchParams(s));
    // FD-58's Approve content link.
    expect(q('status=in_review')).toEqual({ type: null, status: 'in_review', item: null, generate: null });
    expect(q('type=video_script&status=approved')).toEqual({ type: 'video_script', status: 'approved', item: null, generate: null });
    // FD-74's queue opens an item.
    expect(q('item=12')).toEqual({ type: null, status: null, item: 12, generate: null });
    // FD-74's New article opens Generate prefilled.
    expect(q('generate=blog_article&tags=seo')).toEqual({ type: null, status: null, item: null, generate: { type: 'blog_article', tags: ['seo'] } });
    expect(q('generate=blog_article&tags=seo,aeo,seo,bogus')).toEqual({ type: null, status: null, item: null, generate: { type: 'blog_article', tags: ['seo', 'aeo'] } });
    // A value the server would refuse is its default: no filter, no item, Generate on a social post.
    expect(q('status=bogus&type=flyer&item=12abc')).toEqual({ type: null, status: null, item: null, generate: null });
    expect(q('item=0')).toEqual({ type: null, status: null, item: null, generate: null });
    expect(q('generate=flyer')).toEqual({ type: null, status: null, item: null, generate: { type: 'social_post', tags: [] } });
    expect(q('')).toEqual({ type: null, status: null, item: null, generate: null });

    // Written back: the defaults are an empty query, and the order is fixed.
    expect(contentSearch({ type: null, status: null, item: null, generate: null })).toBe('');
    expect(contentSearch({ type: null, status: 'in_review', item: null, generate: null })).toBe('?status=in_review');
    expect(contentSearch({ type: 'social_post', status: 'in_review', item: 7, generate: null })).toBe('?type=social_post&status=in_review&item=7');
    expect(contentSearch({ type: null, status: null, item: null, generate: { type: 'blog_article', tags: ['seo', 'geo'] } })).toBe('?generate=blog_article&tags=seo%2Cgeo');
    for (const s of ['status=in_review', 'item=12', 'generate=blog_article&tags=seo', 'type=ad_creative&status=scheduled&item=3']) {
      expect(contentQuery(new URLSearchParams(contentSearch(q(s)).slice(1))), s).toEqual(q(s));
    }
  });

  it('Publish now shows to staff members only, on approved and scheduled items', () => {
    const NOW = Date.parse('2026-11-13T17:00:00.000Z');
    const past = '2026-11-13T16:00:00.000Z';
    const later = '2026-11-14T16:00:00.000Z';

    // The sheet: a named staff member gets Publish now on an approved or a scheduled item, beside its other actions.
    expect(sheetActions(item({ status: 'approved' }), true, NOW)).toEqual(['save', 'schedule', 'publish_now', 'mark_published']);
    expect(sheetActions(item({ status: 'scheduled', scheduled_for: later }), true, NOW)).toEqual(['save', 'unschedule', 'publish_now', 'mark_published']);
    // Nowhere else, and never without a named staff member (the owner's session gets 403 on the route).
    for (const status of ['drafting', 'needs_consent', 'in_review', 'published'] as const) {
      expect(sheetActions(item({ status }), true, NOW), status).not.toContain('publish_now');
    }
    expect(sheetActions(item({ status: 'approved' }), false, NOW)).toEqual(['save']);
    expect(sheetActions(item({ status: 'scheduled', scheduled_for: past }), false, NOW)).toEqual(['save']);
    // An item with no social network among its channels has nothing to publish to.
    expect(sheetActions(item({ type: 'blog_article', channels: ['website'], status: 'approved' }), true, NOW)).toEqual(['save', 'schedule', 'mark_published']);

    // The card: a scheduled item whose time has come is Due, and its one action is Publish now, for staff members.
    expect(isDue(item({ status: 'scheduled', scheduled_for: past }), NOW)).toBe(true);
    expect(isDue(item({ status: 'scheduled', scheduled_for: '2026-11-13T17:00:00.000Z' }), NOW)).toBe(true);
    expect(isDue(item({ status: 'scheduled', scheduled_for: later }), NOW)).toBe(false);
    expect(isDue(item({ status: 'approved', scheduled_for: null }), NOW)).toBe(false);
    expect(cardAction(item({ status: 'scheduled', scheduled_for: past }), true, NOW)).toEqual({ key: 'publish_now', label: 'Publish now' });
    expect(cardAction(item({ status: 'scheduled', scheduled_for: past }), false, NOW)).toEqual({ key: 'edit', label: 'Edit' });
    expect(cardAction(item({ status: 'scheduled', scheduled_for: later }), true, NOW)).toEqual({ key: 'edit', label: 'Edit' });
    expect(cardAction(item({ status: 'approved' }), true, NOW)).toEqual({ key: 'schedule', label: 'Schedule' });
    // A post already on its way is not due again; a website-only item is never due here.
    const posting = { account_id: 'acct_ig', network: 'instagram' as const, state: 'posting' as const, url: null, error_code: null };
    expect(isDue(item({ status: 'scheduled', scheduled_for: past, posts: [posting] }), NOW)).toBe(false);
    expect(isDue(item({ type: 'blog_article', channels: ['website'], status: 'scheduled', scheduled_for: past }), NOW)).toBe(false);

    // Publish now's refusals read as fixed sentences.
    expect(contentErrorText(new ApiError(409, 'no_accounts'))).toBe('None of this item’s networks has a connected account.');
    expect(contentErrorText(new ApiError(502, 'connector_error'))).toBe('The social network did not answer. Try again.');
    expect(contentErrorText(new ApiError(503, 'no_connector'))).toBe('No social connector is set up. Add one in Setup.');
  });

  it('each account’s result, with its link, and the networks skipped', () => {
    const ig = { account_id: 'acct_ig', network: 'instagram' as const, state: 'published' as const, url: 'https://instagram.demo/p/abc123', error_code: null };
    const fb = { account_id: 'acct_fb', network: 'facebook' as const, state: 'failed' as const, url: null, error_code: 'unavailable' };
    // One line per social channel, in the item's order; a channel with no post row had no connected account.
    expect(postResults(item({ channels: ['instagram', 'facebook', 'tiktok'], status: 'scheduled', posts: [fb, ig] }))).toEqual([
      { network: 'instagram', label: 'Instagram', state: 'published', text: 'Published', url: 'https://instagram.demo/p/abc123' },
      { network: 'facebook', label: 'Facebook', state: 'failed', text: 'Failed (unavailable). The schedule tries it again, up to 3 attempts in all.', url: null },
      { network: 'tiktok', label: 'TikTok', state: 'skipped', text: 'Skipped: not connected', url: null },
    ]);
    expect(postResults(item({ channels: ['youtube'], status: 'published', posts: [{ ...ig, account_id: 'acct_yt', network: 'youtube', state: 'posting', url: null }] }))).toEqual([
      { network: 'youtube', label: 'YouTube', state: 'posting', text: 'Posting…', url: null },
    ]);
    // Nothing was tried yet: no lines, so a card never lists every network as skipped.
    expect(postResults(item({ status: 'scheduled', posts: [] }))).toEqual([]);
    // Only an http(s) link is a link.
    expect(postResults(item({ channels: ['instagram'], posts: [{ ...ig, url: 'javascript:alert(1)' }] }))[0]?.url).toBeNull();
  });

  it('a failed post says who tries it again: the schedule on a scheduled item, Publish now on an approved one, nobody on any other status', () => {
    const post = (error_code: string | null) => [{ account_id: 'acct_fb', network: 'facebook' as const, state: 'failed' as const, url: null, error_code }];
    const text = (status: ContentItem['status'], error_code: string | null = 'unavailable') =>
      postResults(item({ channels: ['facebook'], status, posts: post(error_code) }))[0]?.text;
    expect(text('scheduled')).toBe('Failed (unavailable). The schedule tries it again, up to 3 attempts in all.');
    expect(text('approved')).toBe('Failed (unavailable). Publish now tries it again, up to 3 attempts in all.');
    // Nothing tries the post again: publishItem refuses an item in any other status.
    expect(text('published')).toBe('Failed (unavailable).');
    expect(text('needs_consent')).toBe('Failed (unavailable).');
    // No error code on the post reads "error", in each wording.
    expect(text('scheduled', null)).toBe('Failed (error). The schedule tries it again, up to 3 attempts in all.');
    expect(text('approved', null)).toBe('Failed (error). Publish now tries it again, up to 3 attempts in all.');
    expect(text('published', null)).toBe('Failed (error).');
  });

  it('Request consent is offered again once the last request is more than 30 days old', () => {
    const NOW = Date.parse('2026-11-13T17:00:00.000Z');
    const DAY = 86_400_000;
    const askedAgo = (ms: number) => item({ status: 'needs_consent', featured: { ...featured('requested'), requested_at: new Date(NOW - ms).toISOString() } });

    // Asked 31 days ago: a named staff member may ask again, on the card and in the sheet.
    expect(cardAction(askedAgo(31 * DAY), true, NOW)).toEqual({ key: 'request_consent', label: 'Request consent' });
    expect(sheetActions(askedAgo(31 * DAY), true, NOW)).toEqual(['save', 'request_consent', 'check_again', 'delete']);
    // Just past 30 days, too.
    expect(cardAction(askedAgo(30 * DAY + 60_000), true, NOW)).toEqual({ key: 'request_consent', label: 'Request consent' });
    // 30 days or less: the server refuses (consent_recently_requested), so only Check again.
    expect(cardAction(askedAgo(30 * DAY), true, NOW)).toEqual({ key: 'check_again', label: 'Check again' });
    expect(cardAction(askedAgo(29 * DAY), true, NOW)).toEqual({ key: 'check_again', label: 'Check again' });
    expect(sheetActions(askedAgo(29 * DAY), true, NOW)).toEqual(['save', 'check_again', 'delete']);
    // Requested with no time on file: not offered.
    expect(cardAction(item({ status: 'needs_consent', featured: featured('requested') }), true, NOW)).toEqual({ key: 'check_again', label: 'Check again' });
    // Never for anyone but a named staff member.
    expect(cardAction(askedAgo(31 * DAY), false, NOW)).toEqual({ key: 'check_again', label: 'Check again' });
    expect(sheetActions(askedAgo(31 * DAY), false, NOW)).toEqual(['save', 'check_again', 'delete']);
  });
});

describe('the demo note on the Content library', () => {
  it('counts the 91 days before now, up to now', () => {
    // 91 days before Nov 10 is Aug 11
    expect(contentNoticeRange(Date.parse('2026-11-10T17:00:00.000Z'))).toEqual({ from: '2026-08-11T17:00:00.000Z', to: '2026-11-10T17:00:00.000Z' });
  });
});
