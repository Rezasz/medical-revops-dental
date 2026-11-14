import { Ellipsis, Inbox, Phone, Sparkles, Sun, type LucideIcon } from 'lucide-react';
import { NAV_SECTIONS, type NavItem, type NavSectionId } from './nav';
import type { RouteDef } from './routes';

/** What a route is on a phone. `review`: read, approve and act, with no editors; `desk_only`: only a note. */
export type PhoneTreatment = 'full' | 'review' | 'desk_only';

export interface BarItem {
  path: '/today' | '/inbox' | '/assistant' | '/calls' | '/more';
  label: string;
  icon: LucideIcon;
  /** the raised round button in the middle */
  centre?: true;
  /** `inbox` shows the count from GET /api/badge */
  badge?: 'inbox';
}

/** The bottom bar below 768px: the same five for both roles. */
export const BAR_ITEMS: readonly BarItem[] = [
  { path: '/today', label: 'Today', icon: Sun },
  { path: '/inbox', label: 'Inbox', icon: Inbox, badge: 'inbox' },
  { path: '/assistant', label: 'Assistant', icon: Sparkles, centre: true },
  { path: '/calls', label: 'Calls', icon: Phone },
  { path: '/more', label: 'More', icon: Ellipsis },
];

// One route pattern per line, trailing commas: this file merges with git's union driver, and later tasks add a line each.
// Keyed by pattern, so a pattern without a line fails phone.test.ts.
export const PHONE_TREATMENT: Readonly<Record<string, PhoneTreatment>> = {
  '/inbox': 'full',
  '/inbox/:id': 'full',
  '/calls': 'full',
  '/patients': 'full',
  '/patients/:id': 'full',
  '/assistant': 'full',
  '/staff': 'review',
  '/settings': 'full',
  '/settings/schedule': 'review',
  '/settings/inbox': 'desk_only',
  '/audit': 'full',
  '/assistant/setup': 'review',
  '/assistant/guardrails': 'review',
  '/playground': 'full',
  '/assistant/tests': 'review',
  '/today': 'full',
  '/assistant/knowledge': 'review',
  '/assistant/knowledge/:id': 'review',
  '/assistant/scenarios': 'review',
  '/assistant/scenarios/:key': 'desk_only',
  '/workflows': 'review',
  '/workflows/:key': 'review',
  '/website': 'review',
  '/reputation': 'review',
  '/reputation/:tab': 'review',
  '/content': 'review',
  '/content/:tab': 'review',
  '/campaigns': 'review',
  '/campaigns/:tab': 'review',
  '/settings/integrations': 'desk_only',
  '/reports': 'full',
  '/more': 'full',
  '/setup': 'desk_only',
  '/help': 'full',
  '/help/:slug': 'full',
};

/** What a desk-only page is, for DeskOnly's "Edit {what} on a computer." One per desk_only pattern, one per line. */
export const DESK_ONLY_WHAT: Readonly<Record<string, string>> = {
  '/assistant/scenarios/:key': 'the scenario editor',
  '/settings/inbox': 'the inbox settings',
  '/settings/integrations': 'the integrations',
  '/setup': 'the setup checklist',
};

/** Routes whose page draws its own back bar below 768px and has no `back`, because the desktop split needs none. */
export const OWN_BACK: ReadonlySet<string> = new Set(['/inbox/:id']);

/** Whether the bottom bar shows: not on a page with a back arrow, not under a sheet, and not over a keyboard. */
export function barVisible(p: { route: RouteDef | null; sheetOpen: boolean; typing: boolean }): boolean {
  if (p.sheetOpen || p.typing) return false;
  if (!p.route) return true;
  return !p.route.back && !OWN_BACK.has(p.route.pattern);
}

const AFTER_OTHERS = ['/settings', '/help'];

/**
 * The nav as More lists it: every item that is not in the bar and not desk-only, grouped in section order with
 * the section's label from NAV_SECTIONS. Settings and Help end their section; a section left empty is dropped.
 */
export function moreSections(items: NavItem[]): { id: NavSectionId; label: string; items: NavItem[] }[] {
  const barPaths = new Set<string>(BAR_ITEMS.map((b) => b.path));
  const shown = items.filter((i) => !barPaths.has(i.path) && PHONE_TREATMENT[i.path] !== 'desk_only');
  // A stable sort keeps the nav's own order for everything else.
  const rank = (i: NavItem) => AFTER_OTHERS.indexOf(i.path) + 1;
  return NAV_SECTIONS.map((s) => ({
    id: s.id,
    label: s.label,
    items: shown.filter((i) => i.section === s.id).sort((a, b) => rank(a) - rank(b)),
  })).filter((s) => s.items.length > 0);
}
