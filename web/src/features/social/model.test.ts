import type { SocialAccountView } from '@contracts';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import { accountControls, bannerLine, compactCount, networkLetter, socialErrorText } from './model';

// Invented accounts; no handle here is real.
const NOW = Date.parse('2026-11-13T18:00:00.000Z');
const account = (o: Partial<SocialAccountView> = {}): SocialAccountView => ({
  id: 'acct_ig',
  network: 'instagram',
  network_label: 'Instagram',
  handle: '@brightsmile.demo',
  name: 'Bright Smile Demo',
  connected: true,
  followers: 12_400,
  auto_publish: false,
  route_inbox: true,
  synced_at: '2026-11-13T17:35:00.000Z',
  ...o,
});

describe('social model', () => {
  it('follower counts and toggles per role', () => {
    // Followers read compact, as the card shows them.
    expect([0, 980, 1000, 1049, 12_400, 12_450, 999_950, 1_250_000].map(compactCount)).toEqual(['0', '980', '1K', '1K', '12.4K', '12.5K', '1M', '1.3M']);

    // An admin edits both toggles on a connected account and may disconnect it; the sync time reads relative.
    expect(accountControls(account(), 'admin', NOW)).toEqual({ connected: true, followers: '12.4K', synced: 'Synced 25 min ago', toggles: 'edit', action: 'disconnect', status: null });
    // Staff see the same toggles read-only, and no button.
    expect(accountControls(account(), 'staff', NOW)).toEqual({ connected: true, followers: '12.4K', synced: 'Synced 25 min ago', toggles: 'read', action: null, status: null });
    // An account that is not connected shows no followers or toggles: an admin gets Connect, staff the words only.
    expect(accountControls(account({ connected: false, auto_publish: false, route_inbox: false }), 'admin', NOW)).toEqual({ connected: false, followers: null, synced: null, toggles: null, action: 'connect', status: 'Not connected' });
    expect(accountControls(account({ connected: false }), 'staff', NOW)).toEqual({ connected: false, followers: null, synced: null, toggles: null, action: null, status: 'Not connected' });
    // "Just now" and "Yesterday" read in the sentence's case.
    expect(accountControls(account({ synced_at: '2026-11-13T17:59:40.000Z' }), 'staff', NOW).synced).toBe('Synced just now');
    expect(accountControls(account({ synced_at: '2026-11-12T10:00:00.000Z' }), 'staff', NOW).synced).toBe('Synced yesterday');

    // The banner counts the connected accounts.
    const four = [account(), account({ id: 'a2' }), account({ id: 'a3' }), account({ id: 'a4' }), account({ id: 'a5', connected: false })];
    expect(bannerLine(four)).toBe('4 accounts connected. Comments and DMs from routed accounts land in the shared Inbox.');
    expect(bannerLine([account()])).toBe('1 account connected. Comments and DMs from routed accounts land in the shared Inbox.');
    expect(bannerLine([])).toBe('0 accounts connected. Comments and DMs from routed accounts land in the shared Inbox.');

    // The letter chip, and fixed sentences for each refusal.
    expect(networkLetter(account({ network: 'google_business', network_label: 'Google Business Profile' }))).toBe('G');
    expect(networkLetter(account({ network: 'x', network_label: 'X' }))).toBe('X');
    expect(socialErrorText(new ApiError(403, 'forbidden'))).toBe('Only an admin can change connected accounts.');
    expect(socialErrorText(new ApiError(409, 'not_connected'))).toBe('This account is not connected any more. Reload to see where it is now.');
    expect(socialErrorText(new ApiError(502, 'connector_error'))).toBe('The social network did not answer. Try again.');
    expect(socialErrorText(new ApiError(503, 'no_connector'))).toBe('No social connector is set up. Add one in Setup.');
    expect(socialErrorText(new Error('boom'))).toBe('That did not work. Try again.');
  });
});
