import { BarChart3, BookOpen, FlaskConical, Inbox, ListChecks, Settings, Users, type LucideIcon } from 'lucide-react';
import { ScrollText } from 'lucide-react';

export type NavRole = 'admin' | 'agent';
export type NavSectionId = 'workspace' | 'assistant' | 'practice';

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
  { id: 'assistant', label: 'AI assistant' },
  { id: 'practice', label: 'Practice' },
];

export const NAV_ITEMS: NavItem[] = [
  { path: '/leads', label: 'Inbox', icon: Inbox, section: 'workspace', roles: ['admin'], badge: 'inbox' },
  { path: '/my-leads', label: 'My inbox', icon: ListChecks, section: 'workspace', roles: ['agent'] },
  { path: '/reports', label: 'Reports', icon: BarChart3, section: 'workspace', roles: ['admin'] },
  { path: '/playbooks', label: 'Playbooks', icon: BookOpen, section: 'assistant', roles: ['admin'] },
  { path: '/playground', label: 'Playground', icon: FlaskConical, section: 'assistant', roles: ['admin'] },
  { path: '/agents', label: 'Team', icon: Users, section: 'practice', roles: ['admin'] },
  { path: '/settings', label: 'Setup & settings', icon: Settings, section: 'practice', roles: ['admin', 'agent'] },
  { path: '/audit', label: 'Audit log', icon: ScrollText, section: 'practice', roles: ['admin'] },
];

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
