import type { SocialAccountView } from '@contracts';
import type { NavRole } from '../../app/nav';
import { ApiError } from '../../lib/api';
import { relativeTime } from '../reputation/model';

// The Connected accounts tab's pure parts (plan FD-77 "Web: Connected accounts tab"): the banner, each card's lines and
// controls per role, the letter chip, and a fixed sentence for each refusal.

const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** Followers as a card shows them: "980", "12.4K", "1.3M". */
export function compactCount(n: number): string {
  return COMPACT.format(Math.max(0, Math.round(n)));
}

export interface AccountControls {
  connected: boolean;
  /** "12.4K"; null when not connected */
  followers: string | null;
  /** "Synced 25 min ago"; null when not connected */
  synced: string | null;
  /** an admin changes the toggles, staff read them; a card that is not connected has none */
  toggles: 'edit' | 'read' | null;
  /** an admin's button: Connect or Disconnect */
  action: 'connect' | 'disconnect' | null;
  /** "Not connected" for an account that is not */
  status: string | null;
}

/**
 * One card's lines and controls. Connect, disconnect and the toggles are an admin's (the server answers staff 403), so
 * staff see a connected account's toggles read-only and no button. An account that is not connected shows nothing the
 * mirror may still hold.
 */
export function accountControls(a: SocialAccountView, role: NavRole, nowMs: number): AccountControls {
  const admin = role === 'admin';
  if (!a.connected) return { connected: false, followers: null, synced: null, toggles: null, action: admin ? 'connect' : null, status: 'Not connected' };
  const ago = relativeTime(a.synced_at, nowMs);
  return {
    connected: true,
    followers: compactCount(a.followers),
    synced: `Synced ${ago === 'Just now' || ago === 'Yesterday' ? ago.toLowerCase() : ago}`,
    toggles: admin ? 'edit' : 'read',
    action: admin ? 'disconnect' : null,
    status: null,
  };
}

/** The banner: "4 accounts connected. Comments and DMs from routed accounts land in the shared Inbox." */
export function bannerLine(accounts: readonly SocialAccountView[]): string {
  const n = accounts.filter((a) => a.connected).length;
  return `${n} ${n === 1 ? 'account' : 'accounts'} connected. Comments and DMs from routed accounts land in the shared Inbox.`;
}

/** The letter chip: the network's first letter. */
export function networkLetter(a: SocialAccountView): string {
  return (a.network_label.trim()[0] ?? '?').toUpperCase();
}

const codeOf = (err: unknown): string => (err instanceof ApiError ? err.code : 'network');

/** The fixed sentence for a refused account change; never the server's words. */
export function socialErrorText(err: unknown): string {
  switch (codeOf(err)) {
    case 'forbidden':
      return 'Only an admin can change connected accounts.';
    case 'not_connected':
      return 'This account is not connected any more. Reload to see where it is now.';
    case 'not_found':
      return 'This account no longer exists. Reload the page.';
    case 'connector_error':
      return 'The social network did not answer. Try again.';
    case 'no_connector':
      return 'No social connector is set up. Add one in Setup.';
    case 'invalid_request':
      return 'That change was not accepted. Reload and try again.';
    default:
      return 'That did not work. Try again.';
  }
}

/** Where the accounts' words come from when no connector is set up. */
export const NO_SOCIAL_CONNECTOR = 'Connect a social accounts provider in Setup to see your accounts here.';

/** The two toggles' words, the plan's, word for word. */
export const AUTO_PUBLISH = {
  title: 'Auto-publish approved content',
  sub: 'Scheduled posts go out at their time without anyone pressing Publish. Nothing skips approval.',
} as const;
export const ROUTE_INBOX = { title: 'Route comments & DMs to Inbox' } as const;
