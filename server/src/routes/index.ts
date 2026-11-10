import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { agentRoutes } from './agents.js';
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

export type RouteModule = (app: FastifyInstance, deps: AppDeps) => Promise<void>;

// One import line above and one entry below per module; git merges this file with the union driver.
export const ROUTE_MODULES: readonly RouteModule[] = [
  authRoutes,
  whatsappRoutes,
  agentRoutes,
  leadRoutes,
  playbookRoutes,
  settingsRoutes,
  playgroundRoutes,
  pushRoutes,
  reportRoutes,
  auditRoutes,
  integrationRoutes,
];
