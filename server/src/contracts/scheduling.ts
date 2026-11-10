// Scheduling rules, the slot finder's request and answer, and the week template (spec §6.7). Dentrix owns the blocks;
// the app owns which visit type may use which block, lengths, notice, and how offers are ranked.

import type { AppointmentType, BlockKind, Provider, ScheduleBlock } from '../integrations/contracts/pms.js';
import type { LocalDate, LocalTime, Weekday } from '../lib/time.js';

export interface AppointmentTypeRule {
  type: AppointmentType;
  label: string;
  /** 15 to 240, a multiple of 15 */
  minutes: number;
  /** the default provider: a role, or one provider's id */
  provider: { kind: 'dentist' | 'hygienist' } | { id: string };
  /** allowed blocks: at least one, never `lunch` */
  blocks: Exclude<BlockKind, 'lunch'>[];
  /** a production type: production blocks are kept for these */
  production: boolean;
  /** offered on online booking */
  self_bookable: boolean;
  /** earliest start from now */
  min_notice_minutes: number;
  note: string | null;
}

export interface SchedulingRules {
  /** one rule per appointment type */
  types: AppointmentTypeRule[];
  max_offers: number;
  step_minutes: 15;
  /** two offers for the same provider and day start at least this far apart */
  spread_minutes: number;
}

export interface SlotRequest {
  type: AppointmentType;
  from: LocalDate;
  /** inclusive; at most 14 days after `from` */
  to: LocalDate;
  /** a hard filter */
  provider_id?: string;
  /** soft: ranks, never filters */
  prefer?: { days?: Weekday[]; from?: LocalTime; to?: LocalTime };
  /** times already offered and declined */
  exclude?: { date: LocalDate; start: LocalTime }[];
}

export interface Slot {
  date: LocalDate;
  start: LocalTime;
  end: LocalTime;
  provider_id: string;
  operatory_id: string;
  block_id: string;
  block_kind: BlockKind;
  /** true only when a preference was stated and every stated part of it holds */
  matches_preference: boolean;
}

/** The seven days of the template from `from`, as Dentrix keeps them. */
export interface SchedulingTemplate {
  from: LocalDate;
  to: LocalDate;
  providers: Provider[];
  blocks: ScheduleBlock[];
}

export interface SchedulingApi {
  'GET /api/scheduling/rules': { res: { rules: SchedulingRules } };
  'PUT /api/scheduling/rules': { body: { rules: SchedulingRules }; res: { rules: SchedulingRules } };
  'GET /api/scheduling/template': { query: { from?: string }; res: SchedulingTemplate };
  'POST /api/scheduling/slots': { body: SlotRequest; res: { slots: Slot[] } };
}

export const SCHEDULING_ROUTES = [
  'GET /api/scheduling/rules',
  'PUT /api/scheduling/rules',
  'GET /api/scheduling/template',
  'POST /api/scheduling/slots',
] as const satisfies readonly (keyof SchedulingApi)[];
