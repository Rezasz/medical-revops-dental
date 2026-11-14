// The KPI registry (FD-80): `KpiDef` and `KPIS` only. Each group module exports one const per KPI, named as its key in
// camelCase, typed with `import type` from here, so no group module needs this file at run time. The list is one KPI per
// line, with trailing commas, in the plan table's order: git merges this file with the union driver.

import type { KpiGroup, KpiValue, KpiWindow } from '../../contracts.js';
import type { AppDeps } from '../../deps.js';
import type { Range } from '../range.js';
import { assistantReply, containment, personReply, transferRate } from './frontdesk.js';
import { contentPerWeek, rating, reviewReplyTime, reviewRequests, visibility, websiteConversion } from './growth.js';
import { arOver, costPerBooked } from './money.js';
import { cancellationRate, chairHours, eligibilityAutomation, fillRate, noShowRate, openChairTime, priorAuthTurnaround } from './operations.js';
import { emergencyConversion, newPatientConversion, recallConversion, recallPopulation, treatmentConversion, unscheduledTreatment } from './patients.js';

export interface KpiDef {
  key: string;
  group: KpiGroup;
  label: string;
  /** how the figure is counted, in a sentence or two */
  how: string;
  window: KpiWindow;
  better: 'higher' | 'lower' | null;
  /** what the numerator and denominator count, plural ("conversations"); null when they are not counts */
  noun: string | null;
  /** where the figure comes from, in words: our own function's owner, or the mock's label */
  source: string;
  /** `previous` is always null here: compute.ts sets it from the previous period */
  compute(deps: AppDeps, r: Range, now: Date, signal: AbortSignal): Promise<KpiValue>;
}

export const KPIS: readonly KpiDef[] = [
  containment,
  transferRate,
  assistantReply,
  personReply,
  newPatientConversion,
  emergencyConversion,
  recallPopulation,
  recallConversion,
  unscheduledTreatment,
  treatmentConversion,
  eligibilityAutomation,
  priorAuthTurnaround,
  fillRate,
  noShowRate,
  cancellationRate,
  chairHours,
  openChairTime,
  arOver,
  costPerBooked,
  rating,
  reviewReplyTime,
  reviewRequests,
  websiteConversion,
  contentPerWeek,
  visibility,
];
