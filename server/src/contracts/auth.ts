// Sign-in and the signed-in user.

import type { Ok, SessionUser } from './common.js';

/**
 * The signed-in user; name is the staff member's full name, null for the owner. must_change is set while the member
 * holds a temporary password: until it is changed, only me, password and logout answer (403 password_change_required).
 */
export interface MeResponse {
  user: SessionUser;
  name: string | null;
  must_change: boolean;
}

export interface AdminLoginRequest {
  username: string;
  password: string;
}

export interface AgentLoginRequest {
  whatsapp: string;
  pin: string;
}

export interface StaffLoginRequest {
  email: string;
  password: string;
}

/** The member's current password (the temporary one while must_change) and the new one, at least 12 characters. */
export interface PasswordChangeRequest {
  current_password: string;
  new_password: string;
}

export interface AuthApi {
  'POST /api/auth/admin/login': { body: AdminLoginRequest; res: MeResponse };
  'POST /api/auth/agent/login': { body: AgentLoginRequest; res: MeResponse };
  'POST /api/auth/staff/login': { body: StaffLoginRequest; res: MeResponse };
  'POST /api/auth/password': { body: PasswordChangeRequest; res: Ok };
  'POST /api/auth/logout': { res: Ok };
  'GET /api/auth/me': { res: MeResponse };
}

export const AUTH_ROUTES = [
  'POST /api/auth/admin/login',
  'POST /api/auth/agent/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',
  'POST /api/auth/staff/login',
  'POST /api/auth/password',
] as const satisfies readonly (keyof AuthApi)[];
