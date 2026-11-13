import type { ComponentType } from 'react';
import type { SitePages } from './api';
import { BookingPanel } from './booking/BookingPanel';
import { PagesPanel } from './PagesPanel';

/** A tab of the Website page: `order` places it, whatever order the union-merged list holds them in (model.ts sortTabs). */
export interface WebsiteTab {
  id: string;
  label: string;
  order: number;
  Panel: ComponentType<{ site: SitePages }>;
}

// One entry per line, trailing commas: this list merges with git's union driver. FD-69 adds `booking`.
export const WEBSITE_TABS: WebsiteTab[] = [
  { id: 'pages', label: 'Pages & editor', order: 10, Panel: PagesPanel },
  { id: 'booking', label: 'Booking & forms', order: 20, Panel: BookingPanel },
];
