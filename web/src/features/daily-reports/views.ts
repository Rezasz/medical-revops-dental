import type { DailyReport } from '@contracts';
import type { ComponentType } from 'react';
import { ArAgingView } from './ArAgingView';
import { HuddleView } from './HuddleView';
import { TreatmentListView } from './TreatmentListView';
import { WeeklySummaryView } from './WeeklySummaryView';

/** How each report is drawn, by its workflow key. One per line, trailing commas: this list merges with git's union driver. FD-52 adds its three. */
export const REPORT_VIEWS: Record<string, ComponentType<{ report: DailyReport }>> = {
  morning_huddle: HuddleView,
  treatment_list: TreatmentListView,
  ar_aging: ArAgingView,
  weekly_summary: WeeklySummaryView,
};
