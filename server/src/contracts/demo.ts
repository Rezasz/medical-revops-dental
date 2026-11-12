// Play the night (spec section 11, Demo 2; plan FD-48): one admin button runs demo time from closing to 07:00 on the
// next open day with the real scheduler, scripted patients in the mocks and the real assistant. The view carries kinds,
// counts and times only: never a name, a number or text.

import type { IsoTime } from './common.js';

/** Why the night cannot start, checked in this order. */
export type NightBlock = 'no_llm' | 'no_mocks' | 'running' | 'demo_time_limit' | 'outreach_paused';

export type NightPipKind = 'sent' | 'reply' | 'booked' | 'handoff' | 'opt_out' | 'job';

export interface NightView {
  id: string;
  state: 'running' | 'done' | 'failed' | 'interrupted';
  from: IsoTime;
  to: IsoTime;
  /** the demo time the night has reached */
  at: IsoTime;
  /** real time */
  started_at: IsoTime;
  /** real time; null while running */
  finished_at: IsoTime | null;
  /** an error class, when the night failed */
  error: string | null;
  counts: Record<NightPipKind, number>;
  /** what each step added, at most 200 */
  pips: { at: IsoTime; kind: NightPipKind; n: number }[];
}

export interface DemoApi {
  'GET /api/demo/night': { res: { night: NightView | null; available: { ok: true; from: IsoTime; to: IsoTime } | { ok: false; reason: NightBlock } } };
  /** 202; 409 { error: NightBlock } */
  'POST /api/demo/night': { res: { night: NightView } };
}

export const DEMO_ROUTES = [
  'GET /api/demo/night',
  'POST /api/demo/night',
] as const satisfies readonly (keyof DemoApi)[];
