import { Sparkles } from 'lucide-react';
import { BarChart3, BookOpen, Contact, FlaskConical, Inbox, ListChecks, Settings, Users, type LucideIcon } from 'lucide-react';
import { Route as RouteIcon } from 'lucide-react';
import { ScrollText } from 'lucide-react';
import { CalendarDays } from 'lucide-react';
import { Sun } from 'lucide-react';
import { ClipboardCheck } from 'lucide-react';
import { ShieldCheck } from 'lucide-react';
import { SlidersHorizontal } from 'lucide-react';
import { Workflow } from 'lucide-react';
import { Waypoints } from 'lucide-react';
import { Phone } from 'lucide-react';
import { Globe } from 'lucide-react';
import { Star } from 'lucide-react';
import { Megaphone } from 'lucide-react';
import { Plug } from 'lucide-react';
import { Activity } from 'lucide-react';
import { LifeBuoy } from 'lucide-react';
import type { SessionUser } from '@contracts';

export type NavRole = 'admin' | 'staff';
export type NavSectionId = 'workspace' | 'growth' | 'assistant' | 'practice';

export interface NavSection {
  id: NavSectionId;
  label: string;
}

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  section: NavSectionId;
  roles: NavRole[];
  /** `inbox` shows the count from GET /api/badge */
  badge?: 'inbox';
}

// One entry per line, trailing commas: these lists merge with git's union driver, and later tasks add a line each.
export const NAV_SECTIONS: NavSection[] = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'growth', label: 'Growth' },
  { id: 'assistant', label: 'AI assistant' },
  { id: 'practice', label: 'Practice' },
];

export const NAV_ITEMS: NavItem[] = [
  { path: '/today', label: 'Today', icon: Sun, section: 'workspace', roles: ['admin', 'staff'] },
  { path: '/inbox', label: 'Inbox', icon: Inbox, section: 'workspace', roles: ['admin', 'staff'], badge: 'inbox' },
  { path: '/calls', label: 'Calls', icon: Phone, section: 'workspace', roles: ['admin', 'staff'] },
  { path: '/workflows', label: 'Workflows', icon: Waypoints, section: 'workspace', roles: ['admin', 'staff'] },
  { path: '/patients', label: 'Patients', icon: Contact, section: 'workspace', roles: ['admin', 'staff'] },
  { path: '/reports', label: 'Reports', icon: Activity, section: 'workspace', roles: ['admin', 'staff'] },
  { path: '/assistant', label: 'Ask AI', icon: Sparkles, section: 'workspace', roles: ['admin', 'staff'] },
  { path: '/website', label: 'Website', icon: Globe, section: 'growth', roles: ['admin', 'staff'] },
  { path: '/assistant/setup', label: 'Setup', icon: SlidersHorizontal, section: 'assistant', roles: ['admin', 'staff'] },
  { path: '/assistant/scenarios', label: 'Scenarios', icon: Workflow, section: 'assistant', roles: ['admin', 'staff'] },
  { path: '/assistant/knowledge', label: 'Knowledge', icon: BookOpen, section: 'assistant', roles: ['admin', 'staff'] },
  { path: '/assistant/guardrails', label: 'Guardrails', icon: ShieldCheck, section: 'assistant', roles: ['admin', 'staff'] },
  { path: '/playground', label: 'Playground', icon: FlaskConical, section: 'assistant', roles: ['admin', 'staff'] },
  { path: '/assistant/tests', label: 'Tests', icon: ClipboardCheck, section: 'assistant', roles: ['admin', 'staff'] },
  { path: '/reputation', label: 'Reputation', icon: Star, section: 'growth', roles: ['admin', 'staff'] },
  { path: '/setup', label: 'Setup checklist', icon: ListChecks, section: 'practice', roles: ['admin'] },
  { path: '/staff', label: 'Team', icon: Users, section: 'practice', roles: ['admin'] },
  { path: '/settings', label: 'Setup & settings', icon: Settings, section: 'practice', roles: ['admin', 'staff'] },
  { path: '/settings/schedule', label: 'Schedule', icon: CalendarDays, section: 'practice', roles: ['admin'] },
  { path: '/settings/inbox', label: 'Inbox settings', icon: RouteIcon, section: 'practice', roles: ['admin'] },
  { path: '/audit', label: 'Audit log', icon: ScrollText, section: 'practice', roles: ['admin'] },
  { path: '/content', label: 'Content', icon: Sparkles, section: 'growth', roles: ['admin', 'staff'] },
  { path: '/campaigns', label: 'Campaigns', icon: Megaphone, section: 'growth', roles: ['admin', 'staff'] },
  { path: '/settings/integrations', label: 'Integrations', icon: Plug, section: 'practice', roles: ['admin'] },
  { path: '/help', label: 'Help', icon: LifeBuoy, section: 'practice', roles: ['admin', 'staff'] },
];

/** The nav a user gets: the owner counts as an admin, as do staff whose role is admin. */
export function navRoleOf(user: SessionUser): NavRole {
  return user.kind === 'owner' || user.role === 'admin' ? 'admin' : 'staff';
}

export interface NavGroup {
  section: NavSection;
  items: NavItem[];
}

/** The role's items grouped by section, in section order; a section with nothing for the role is left out. */
export function navFor(role: NavRole): NavGroup[] {
  return NAV_SECTIONS.map((section) => ({
    section,
    items: NAV_ITEMS.filter((i) => i.section === section.id && i.roles.includes(role)),
  })).filter((g) => g.items.length > 0);
}
