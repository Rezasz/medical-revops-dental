// The access class of every API route (FD-6). Each API_ROUTES entry is in exactly one list, which
// routes/staff.test.ts checks and walks. This file merges with git's union driver: one route per line, trailing
// commas, and a task adds its routes on lines of their own.

import type { ApiRoute } from '../src/contracts.js';

/** Answered without a session. Logout is public: signing out while signed out is a no-op. */
export const PUBLIC: readonly ApiRoute[] = [
  'GET /api/health',
  'POST /api/auth/admin/login',
  'POST /api/auth/agent/login',
  'POST /api/auth/logout',
  'POST /api/auth/staff/login',
];

/** The owner and staff admins only. Every route that was admin-only before FD-6 is here. */
export const ADMIN_ONLY: readonly ApiRoute[] = [
  'GET /api/staff',
  'POST /api/staff',
  'PATCH /api/staff/:id',
  'POST /api/staff/:id/pin',
  'GET /api/whatsapp/me',
  'POST /api/whatsapp/me/link',
  'POST /api/whatsapp/me/unlink',
  'GET /api/settings',
  'PUT /api/settings/llm',
  'POST /api/settings/llm/check',
  'PUT /api/settings/ignore-numbers',
  'GET /api/audit',
  'GET /api/integrations',
  'POST /api/integrations',
  'PATCH /api/integrations/:id',
  'PUT /api/integrations/:id/secrets/:name',
  'DELETE /api/integrations/:id/secrets/:name',
  'POST /api/integrations/:id/enable',
  'POST /api/integrations/:id/disable',
  'POST /api/integrations/:id/test',
  'GET /api/integrations/tools',
  'POST /api/integrations/tools/call',
  'POST /api/staff/:id/temporary-password',
  'POST /api/teams',
  'PATCH /api/teams/:id',
  'PUT /api/teams/:id/members',
  'DELETE /api/teams/:id',
  'POST /api/labels',
  'PATCH /api/labels/:id',
  'DELETE /api/labels/:id',
  'PUT /api/settings/promises',
  'GET /api/scheduling/rules',
  'PUT /api/scheduling/rules',
  'GET /api/scheduling/template',
  'GET /api/crm/sync',
  'POST /api/crm/sync',
  'GET /api/gate',
  'POST /api/gate/outreach/pause',
  'POST /api/gate/outreach/resume',
  'POST /api/gate/demo-allowlist',
  'DELETE /api/gate/demo-allowlist/:phone',
  'GET /api/gate/drops',
  'PUT /api/callbacks/hours',
];

/** Routes that need a staff row (they were agent-only): staff of either role, never the owner. */
export const STAFF_MEMBER_ONLY: readonly ApiRoute[] = [
  'POST /api/auth/password',
  'POST /api/inbox/:id/reply',
  'POST /api/inbox/:id/notes',
  'POST /api/inbox/:id/drafts/:messageId/approve',
  'POST /api/inbox/:id/drafts/:messageId/discard',
  'POST /api/inbox/:id/assign',
  'POST /api/inbox/:id/team',
  'POST /api/inbox/:id/labels',
  'POST /api/inbox/:id/priority',
  'POST /api/inbox/:id/status',
  'POST /api/inbox/:id/assistant',
  'POST /api/inbox/:id/patient',
  'POST /api/inbox/start',
  'POST /api/callbacks/:id/outcome',
];

/** Any signed-in user: the owner and staff of either role. */
export const ANY_USER: readonly ApiRoute[] = [
  'GET /api/auth/me',
  'GET /api/push/key',
  'POST /api/push/subscribe',
  'POST /api/push/unsubscribe',
  'POST /api/push/test',
  'GET /api/badge',
  'GET /api/teams',
  'GET /api/labels',
  'GET /api/settings/promises',
  'POST /api/scheduling/slots',
  'GET /api/patients',
  'GET /api/patients/:id',
  'GET /api/patients/:id/visits',
  'GET /api/patients/:id/plans',
  'GET /api/patients/:id/conversations',
  'PATCH /api/patients/:id',
  'POST /api/patients',
  'GET /api/inbox',
  'GET /api/inbox/:id',
  'GET /api/inbox/assignees',
  'GET /api/callbacks/hours',
  'GET /api/callbacks',
];
