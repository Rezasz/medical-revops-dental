import type { ComponentType } from 'react';
import type { NavRole } from '../../app/nav';
import { Accounts } from '../social/Accounts';
import { Automations } from './Automations';
import { Calendar } from './Calendar';
import { Library } from './Library';

/** A tab of the Content page (`/content/:tab`); the page shows them sorted by `order`, for the viewer's role. */
export interface ContentTab {
  key: string;
  label: string;
  order: number;
  element: ComponentType;
  roles: readonly NavRole[];
}

// One tab per line, trailing commas: this list merges with git's union driver. FD-76 adds Calendar (20) and Automations
// (30), FD-77 Connected accounts (40, key `accounts`, which also shows the header's Connect accounts).
export const CONTENT_TABS: ContentTab[] = [
  { key: 'library', label: 'Library', order: 10, element: Library, roles: ['admin', 'staff'] },
  { key: 'accounts', label: 'Connected accounts', order: 40, element: Accounts, roles: ['admin', 'staff'] },
  { key: 'calendar', label: 'Calendar', order: 20, element: Calendar, roles: ['admin', 'staff'] },
  { key: 'automations', label: 'Automations', order: 30, element: Automations, roles: ['admin', 'staff'] },
];
