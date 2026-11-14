import type { RangePreset } from '@contracts';
import type { ComponentType } from 'react';
import type { NavRole } from '../../app/nav';
import type { ReportsClient } from './api';
import { KpiHead, KpiPanel } from './KpiPanel';
import { LivePanel } from './LivePanel';
import type { RangeSel } from './model';

/** A tab of the Reports page: `order` places it, whatever order the union-merged list holds them in (model.ts sortTabs). */
export interface ReportTab {
  id: string;
  label: string;
  order: number;
  /** who sees the tab; absent for everyone */
  roles?: readonly NavRole[];
  /** the range presets the tab offers, with no Custom; absent for every preset and Custom */
  presets?: readonly RangePreset[];
  /** the page's header text; absent for the Live header */
  Head?: ComponentType;
  Panel: ComponentType<{ client: ReportsClient; range: RangeSel }>;
}

// One entry per line, trailing commas: this list merges with git's union driver. 
export const REPORT_TABS: ReportTab[] = [
  { id: 'live', label: 'Live operations', order: 10, Panel: LivePanel },
  { id: 'kpis', label: 'KPIs', order: 20, roles: ['admin'], presets: ['7d', '30d', '90d'], Head: KpiHead, Panel: KpiPanel },
];
