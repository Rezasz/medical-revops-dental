import type { ComponentType } from 'react';
import type { ReportsClient } from './api';
import { LivePanel } from './LivePanel';
import type { RangeSel } from './model';

/** A tab of the Reports page: `order` places it, whatever order the union-merged list holds them in (model.ts sortTabs). */
export interface ReportTab {
  id: string;
  label: string;
  order: number;
  Panel: ComponentType<{ client: ReportsClient; range: RangeSel }>;
}

// One entry per line, trailing commas: this list merges with git's union driver. FD-80 adds `kpis`.
export const REPORT_TABS: ReportTab[] = [
  { id: 'live', label: 'Live operations', order: 10, Panel: LivePanel },
];
