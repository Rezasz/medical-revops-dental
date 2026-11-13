import type { ContentItem } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import {
  cardAction,
  channelOptions,
  channelsFor,
  contentErrorText,
  contentQuery,
  contentSearch,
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
    expect(sheetActions(item({ status: 'in_review' }), true)).toEqual(['save', 'approve', 'decline']);
    expect(sheetActions(item({ status: 'approved' }), true)).toEqual(['save', 'schedule', 'mark_published']);
    expect(sheetActions(item({ status: 'scheduled' }), true)).toEqual(['save', 'unschedule', 'mark_published']);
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
    // Library, 10, for both roles; the tabs later tasks add have their own tests (calendar-model.test.ts).
    expect(CONTENT_TABS.filter((t) => t.key === 'library').map((t) => [t.key, t.label, t.order, [...t.roles]])).toEqual([['library', 'Library', 10, ['admin', 'staff']]]);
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
});
