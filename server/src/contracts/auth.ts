// Sign-in and the signed-in user.

import type { Agent } from './agents.js';
import type { Ok } from './common.js';

export type MeResponse = { role: 'admin' } | { role: 'agent'; agent: Agent };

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
