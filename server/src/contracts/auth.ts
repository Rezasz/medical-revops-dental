// Sign-in and the signed-in user.

import type { Ok, SessionUser } from './common.js';

/** The signed-in user; name is the staff member's full name, null for the owner. */
export interface MeResponse {
  user: SessionUser;
  name: string | null;
}

export interface AdminLoginRequest {
  username: string;
  password: string;
}

export interface AgentLoginRequest {
  whatsapp: string;
  pin: string;
}

export interface AuthApi {
  'POST /api/auth/admin/login': { body: AdminLoginRequest; res: MeResponse };
  'POST /api/auth/agent/login': { body: AgentLoginRequest; res: MeResponse };
  'POST /api/auth/logout': { res: Ok };
  'GET /api/auth/me': { res: MeResponse };
}

export const AUTH_ROUTES = [
  'POST /api/auth/admin/login',
  'POST /api/auth/agent/login',
  'POST /api/auth/logout',
  'GET /api/auth/me',
] as const satisfies readonly (keyof AuthApi)[];
