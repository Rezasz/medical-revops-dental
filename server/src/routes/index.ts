import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.js';
import { staffRoutes } from './staff.js';
import { authRoutes } from './auth.js';
import { pushRoutes } from './push.js';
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
import { playgroundRoutes } from '../playground/routes.js';
import { callbackRoutes } from '../callbacks/routes.js';
import { todayRoutes } from '../today/routes.js';
import { suiteRoutes } from '../suites/routes.js';
import { knowledgeRoutes } from '../knowledge/routes.js';
import { pastChatRoutes } from '../knowledge/pastChatRoutes.js';
import { routingRoutes } from '../routing/routes.js';
import { guardrailRoutes } from '../assistant/guardrails/routes.js';
import { workflowRoutes } from './workflows.js';
import { setupRoutes } from '../assistant/setupRoutes.js';
import { scenarioRoutes } from '../assistant/scenarioRoutes.js';
import { macroRoutes } from '../macros/routes.js';
import { languageRoutes } from '../assistant/languageRoutes.js';
import { exceptionRoutes } from './exceptions.js';
import { dailyReportRoutes } from './dailyReports.js';
import { referralRoutes } from './referrals.js';
import { treatmentRoutes } from './treatment.js';
import { demoRoutes } from './demo.js';
import { askRoutes } from './ask.js';
import { voiceWebhookRoutes } from '../channels/voiceWebhook.js';
import { callRoutes } from '../calls/routes.js';
import { siteRoutes } from '../site/routes.js';
import { siteChatRoutes } from '../site/chat.js';
import { siteStaffRoutes } from '../site/staffRoutes.js';
import { reputationRoutes } from '../reputation/routes.js';
import { reviewRequestRoutes } from '../reputation/requestRoutes.js';
import { connectorWebhookRoutes } from '../connectors/webhooks.js';
import { bookingPublicRoutes } from '../booking/publicRoutes.js';
import { formsPublicRoutes } from '../forms/submit.js';
import { bookingPageRoutes } from '../booking/pages.js';
import { bookingStaffRoutes } from '../booking/staffRoutes.js';
import { contentRoutes } from '../content/routes.js';
import { contentAutomationRoutes } from '../content/autoRoutes.js';
import { visibilityRoutes } from '../visibility/routes.js';
import { siteEditorRoutes } from '../site/editorRoutes.js';
import { adsRoutes } from '../ads/routes.js';
import { socialRoutes } from '../social/routes.js';
import { integrationsScreenRoutes } from './integrationsScreen.js';
import { reportsRoutes } from '../reports/routes.js';
import { helpRoutes } from '../help/routes.js';
import { kpiRoutes } from '../reports/kpis/routes.js';
import { setupChecklistRoutes } from '../setup/routes.js';
import { surveyRoutes } from '../survey/routes.js';
import { resetRoutes } from '../demo/resetRoutes.js';
import { twilioWebhookRoutes } from '../channels/twilioWebhook.js';
import { infobipWebhookRoutes } from '../channels/infobipWebhook.js';

export type RouteModule = (app: FastifyInstance, deps: AppDeps) => Promise<void>;

// One import line above and one entry below per module; git merges this file with the union driver.
export const ROUTE_MODULES: readonly RouteModule[] = [
  authRoutes,
  whatsappRoutes,
  staffRoutes,
  settingsRoutes,
  pushRoutes,
  auditRoutes,
  integrationRoutes,
  teamRoutes,
  schedulingRoutes,
  channelWebhookRoutes,
  crmRoutes,
  patientRoutes,
  gateRoutes,
  inboxRoutes,
  playgroundRoutes,
  callbackRoutes,
  todayRoutes,
  suiteRoutes,
  pastChatRoutes,
  knowledgeRoutes,
  routingRoutes,
  guardrailRoutes,
  workflowRoutes,
  setupRoutes,
  scenarioRoutes,
  macroRoutes,
  languageRoutes,
  exceptionRoutes,
  dailyReportRoutes,
  referralRoutes,
  treatmentRoutes,
  demoRoutes,
  askRoutes,
  voiceWebhookRoutes,
  callRoutes,
  siteRoutes,
  siteChatRoutes,
  siteStaffRoutes,
  reputationRoutes,
  reviewRequestRoutes,
  connectorWebhookRoutes,
  bookingPublicRoutes,
  formsPublicRoutes,
  bookingPageRoutes,
  bookingStaffRoutes,
  contentRoutes,
  siteEditorRoutes,
  socialRoutes,
  contentAutomationRoutes,
  visibilityRoutes,
  adsRoutes,
  integrationsScreenRoutes,
  reportsRoutes,
  helpRoutes,
  kpiRoutes,
  setupChecklistRoutes,
  surveyRoutes,
  resetRoutes,
  twilioWebhookRoutes,
  infobipWebhookRoutes,
];
