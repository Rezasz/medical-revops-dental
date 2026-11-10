import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { staffRoutes } from './staff.js';
import { authRoutes } from './auth.js';
import { leadRoutes } from './leads.js';
import { playbookRoutes } from './playbooks.js';
import { playgroundRoutes } from './playground.js';
import { pushRoutes } from './push.js';
import { reportRoutes } from './reports.js';
import { settingsRoutes } from './settings.js';
import { whatsappRoutes } from './whatsapp.js';
import { auditRoutes } from './audit.js';
import { integrationRoutes } from './integrations.js';
import { teamRoutes } from './teams.js';
import { schedulingRoutes } from './scheduling.js';
import { channelWebhookRoutes } from '../channels/webhooks.js';
import { crmRoutes } from './crm.js';
import { patientRoutes } from './patients.js';
import { gateRoutes } from './gate.js';
import { inboxRoutes } from './inbox.js';

export type RouteModule = (app: FastifyInstance, deps: AppDeps) => Promise<void>;

// One import line above and one entry below per module; git merges this file with the union driver.
export const ROUTE_MODULES: readonly RouteModule[] = [
  authRoutes,
  whatsappRoutes,
  staffRoutes,
  leadRoutes,
  playbookRoutes,
  settingsRoutes,
  playgroundRoutes,
  pushRoutes,
  reportRoutes,
  auditRoutes,
  integrationRoutes,
  teamRoutes,
  schedulingRoutes,
  channelWebhookRoutes,
  crmRoutes,
  patientRoutes,
  gateRoutes,
  inboxRoutes,
];
