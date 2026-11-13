import type { ComponentType } from 'react';
import type { NavRole } from '../../app/nav';
import { Platforms } from './Platforms';
import { Requests } from './Requests';
import { Reviews } from './Reviews';

/** A tab of the Reputation page (`/reputation/:tab`); the page shows them sorted by `order`, for the viewer's role. */
export interface ReputationTab {
  key: string;
  label: string;
  order: number;
  element: ComponentType;
  roles: readonly NavRole[];
}

// One tab per line, trailing commas: this list merges with git's union driver. FD-71 adds Requests (20) and Platforms (30).
export const REPUTATION_TABS: ReputationTab[] = [
  { key: 'reviews', label: 'Reviews', order: 10, element: Reviews, roles: ['admin', 'staff'] },
  { key: 'requests', label: 'Requests', order: 20, element: Requests, roles: ['admin', 'staff'] },
  { key: 'platforms', label: 'Platforms', order: 30, element: Platforms, roles: ['admin', 'staff'] },
];
