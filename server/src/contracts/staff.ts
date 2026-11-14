// Staff (spec §6.12): the practice's people, admins and staff. The table still says "agent" (the table's name from the
// retired leads core); the API says staff. The owner (break-glass env admin) is never a staff member.

import type { IsoTime, StaffRole } from './common.js';

export interface Agent {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  /** E.164, unique */
  whatsapp: string;
  active: boolean;
  created_at: IsoTime;
  /** true when 3 lockouts in 24 h voided the PIN (admin must send a new one) or no PIN was ever issued */
  pin_void: boolean;
  /** set while the agent is locked out after 5 wrong PINs */
  pin_locked_until: IsoTime | null;
  /** a demo team member: the API refuses to change them or to send them a PIN (`demoRefused` in routes/staff.ts, `issuePin` in auth/pins.ts) */
  demo: boolean;
}

export type PinIssueResult =
  | { ok: true }
  | { ok: false; error: 'whatsapp_not_linked' | 'send_failed' | 'agent_not_found' | 'agent_demo' };

export interface AgentPins {
  /** New random PIN, bcrypt-hashed, sent from the business number. Never returned. */
  issuePin(agentId: number): Promise<PinIssueResult>;
}

export interface StaffMember extends Agent {
  role: StaffRole;
  /** job title shown on the Team page, e.g. "Office manager" */
  title: string | null;
}

export interface StaffInput {
  first_name: string;
  last_name: string;
  /** required, unique in any case */
  email: string;
  whatsapp: string;
  active: boolean;
  role: StaffRole;
  title: string | null;
}

export interface CreateStaffResponse {
  member: StaffMember;
  pin: PinIssueResult;
}

/** A temporary password, shown to the admin once: the server keeps only its hash and never returns it again. */
export interface TemporaryPasswordResponse {
  password: string;
}

export interface StaffApi {
  'GET /api/staff': { res: StaffMember[] };
  'POST /api/staff': { body: StaffInput; res: CreateStaffResponse };
  'PATCH /api/staff/:id': { params: { id: string }; body: Partial<StaffInput>; res: StaffMember };
  'POST /api/staff/:id/pin': { params: { id: string }; res: PinIssueResult };
  'POST /api/staff/:id/temporary-password': { params: { id: string }; res: TemporaryPasswordResponse };
}

export const STAFF_ROUTES = [
  'GET /api/staff',
  'POST /api/staff',
  'PATCH /api/staff/:id',
  'POST /api/staff/:id/pin',
  'POST /api/staff/:id/temporary-password',
] as const satisfies readonly (keyof StaffApi)[];
