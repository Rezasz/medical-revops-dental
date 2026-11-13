// Calls (FD-64, spec §6.10): the record of each call on the practice's line, its transcript (the voice thread's
// `call_turn` messages) and the voice agent's settings. A summary is built in code from ids and codes, never from
// anyone's words.

import type { AnsweredBy, CallState } from '../integrations/contracts/mockVoice.js';
import type { LocalDate } from '../lib/time.js';
import type { IsoTime } from './common.js';
import type { Identity } from './conversations.js';

export type CallDirection = 'inbound' | 'outbound';

export const CALL_OUTCOMES = ['booked', 'rescheduled', 'new_patient_booked', 'handed_off', 'urgent_handoff', 'voicemail', 'missed', 'no_answer', 'answered'] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

export const VOICE_COVERAGES = ['off', 'after_hours', 'overflow', 'after_hours_overflow', 'always'] as const;
export type VoiceCoverage = (typeof VOICE_COVERAGES)[number];

/** settings key `voice_agent` */
export interface VoiceAgentSettings {
  coverage: VoiceCoverage;
  greeting: string;
}

export interface VoiceReadiness {
  /** an enabled voice channel */
  channel: boolean;
  /** FD-30's turn can run */
  llm: boolean;
}

export const CALL_FILTERS = ['all', 'agent', 'staff', 'handed_off'] as const;
export type CallFilter = (typeof CALL_FILTERS)[number];

export interface CallListItem {
  id: number;
  direction: CallDirection;
  after_hours: boolean;
  started_at: IsoTime;
  state: CallState;
  /** E.164 */
  caller: string;
  patient_id: string | null;
  patient_name: string | null;
  /** at the call's end, or now while live */
  identity: Identity;
  handled_by: 'agent' | 'staff' | null;
  /** the team's name */
  handoff_team: string | null;
  outcome: CallOutcome | null;
  duration_s: number | null;
  summary: string;
  conversation_id: number;
}

export interface CallTurnView {
  id: number;
  speaker: 'agent' | 'caller';
  text: string;
  /** from speechMs */
  at_ms: number;
  voicemail: boolean;
}

export interface CallDetail extends CallListItem {
  answered_by: AnsweredBy | null;
  language: 'en' | 'es' | null;
  actions: { name: string; ok: boolean }[];
  transcript: CallTurnView[];
}

export interface CallStats {
  from: LocalDate;
  to: LocalDate;
  calls: number;
  inbound: number;
  outbound: number;
  agent_answered: number;
  staff_answered: number;
  /** agent ÷ inbound */
  agent_pct: number | null;
  booked: number;
  new_patients: number;
  moved: number;
  handed_off: number;
  urgent: number;
  missed: number;
  voicemails: number;
  after_hours: number;
  by_outcome: Record<CallOutcome, number>;
  /** 24, practice time */
  by_hour: number[];
}

export interface CallsApi {
  'GET /api/calls': {
    query: { filter?: CallFilter; day?: LocalDate; patient_id?: string; before?: string; limit?: string /* 1–100, 50 */ };
    res: { calls: CallListItem[]; next_before: string | null; stats: CallStats /* the day */ };
  };
  'GET /api/calls/:id': { params: { id: string }; res: { call: CallDetail } };
  'GET /api/voice/settings': { res: { settings: VoiceAgentSettings; ready: VoiceReadiness } };
  'PUT /api/voice/settings': { body: VoiceAgentSettings; res: { settings: VoiceAgentSettings; ready: VoiceReadiness } };
}

export const CALLS_ROUTES = ['GET /api/calls', 'GET /api/calls/:id', 'GET /api/voice/settings', 'PUT /api/voice/settings'] as const satisfies readonly (keyof CallsApi)[];
