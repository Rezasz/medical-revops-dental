// Shared API shapes, split by area under contracts/. To add an area, create contracts/<area>.ts exporting <Area>Api
// and <AREA>_ROUTES, then add one line to each list below (one entry per line, trailing comma: git merges this file with the union driver).

export * from './contracts/common.js';
export * from './contracts/auth.js';
export * from './contracts/whatsapp.js';
export * from './contracts/staff.js';
export * from './contracts/llm.js';
export * from './contracts/settings.js';
export * from './contracts/push.js';
export * from './contracts/practice.js';
export * from './contracts/audit.js';
export * from './contracts/integrations.js';
export * from './contracts/conversations.js';
export * from './contracts/teams.js';
export * from './contracts/connectors.js';
export * from './contracts/scheduling.js';
export * from './contracts/channels.js';
export * from './contracts/crm.js';
export * from './contracts/patients.js';
export * from './contracts/gate.js';
export * from './contracts/inbox.js';
export * from './contracts/actions.js';
export * from './contracts/assistant.js';
export * from './contracts/playground.js';
export * from './contracts/callbacks.js';
export * from './contracts/waitlist.js';
export * from './contracts/today.js';
export * from './contracts/suites.js';
export * from './contracts/knowledge.js';
export * from './contracts/routing.js';
export * from './contracts/guardrails.js';
export * from './contracts/workflows.js';
export * from './contracts/setup.js';
export * from './contracts/scenarios.js';
export * from './contracts/macros.js';
export * from './contracts/languages.js';
export * from './contracts/exceptions.js';
export * from './contracts/dailyReports.js';
export * from './contracts/referrals.js';
export * from './contracts/treatment.js';
export * from './contracts/demo.js';
export * from './contracts/ask.js';
export * from './contracts/calls.js';
export * from './contracts/site.js';
export * from './contracts/reputation.js';
export * from './contracts/booking.js';
export * from './contracts/content.js';
export * from './contracts/siteEditor.js';
export * from './contracts/social.js';
export * from './contracts/contentAutomations.js';
export * from './contracts/visibility.js';
export * from './contracts/ads.js';
export * from './contracts/reports.js';
export * from './contracts/help.js';
export * from './contracts/survey.js';

import { COMMON_ROUTES, type CommonApi } from './contracts/common.js';
import { AUTH_ROUTES, type AuthApi } from './contracts/auth.js';
import { WHATSAPP_ROUTES, type WhatsappApi } from './contracts/whatsapp.js';
import { STAFF_ROUTES, type StaffApi } from './contracts/staff.js';
import { SETTINGS_ROUTES, type SettingsApi } from './contracts/settings.js';
import { PUSH_ROUTES, type PushApi } from './contracts/push.js';
import { AUDIT_ROUTES, type AuditApi } from './contracts/audit.js';
import { INTEGRATIONS_ROUTES, type IntegrationsApi } from './contracts/integrations.js';
import { INTEGRATION_TOOLS_ROUTES, type IntegrationToolsApi } from './contracts/integrations.js';
import { TEAMS_ROUTES, type TeamsApi } from './contracts/teams.js';
import { CONNECTORS_ROUTES, type ConnectorsApi } from './contracts/connectors.js';
import { SCHEDULING_ROUTES, type SchedulingApi } from './contracts/scheduling.js';
import { CHANNELS_ROUTES, type ChannelsApi } from './contracts/channels.js';
import { CRM_ROUTES, type CrmApi } from './contracts/crm.js';
import { PATIENTS_ROUTES, type PatientsApi } from './contracts/patients.js';
import { GATE_ROUTES, type GateApi } from './contracts/gate.js';
import { INBOX_ROUTES, type InboxApi } from './contracts/inbox.js';
import { ACTIONS_ROUTES, type ActionsApi } from './contracts/actions.js';
import { ASSISTANT_ROUTES, type AssistantApi } from './contracts/assistant.js';
import { PLAYGROUND_ROUTES, type PlaygroundApi } from './contracts/playground.js';
import { CALLBACKS_ROUTES, type CallbacksApi } from './contracts/callbacks.js';
import { WAITLIST_ROUTES, type WaitlistApi } from './contracts/waitlist.js';
import { TODAY_ROUTES, type TodayApi } from './contracts/today.js';
import { SUITES_ROUTES, type SuitesApi } from './contracts/suites.js';
import { KNOWLEDGE_ROUTES, type KnowledgeApi } from './contracts/knowledge.js';
import { ROUTING_ROUTES, type RoutingApi } from './contracts/routing.js';
import { GUARDRAILS_ROUTES, type GuardrailsApi } from './contracts/guardrails.js';
import { WORKFLOWS_ROUTES, type WorkflowsApi } from './contracts/workflows.js';
import { SETUP_ROUTES, type SetupApi } from './contracts/setup.js';
import { SCENARIOS_ROUTES, type ScenariosApi } from './contracts/scenarios.js';
import { MACROS_ROUTES, type MacrosApi } from './contracts/macros.js';
import { LANGUAGES_ROUTES, type LanguagesApi } from './contracts/languages.js';
import { EXCEPTIONS_ROUTES, type ExceptionsApi } from './contracts/exceptions.js';
import { DAILY_REPORTS_ROUTES, type DailyReportsApi } from './contracts/dailyReports.js';
import { REFERRALS_ROUTES, type ReferralsApi } from './contracts/referrals.js';
import { TREATMENT_ROUTES, type TreatmentApi } from './contracts/treatment.js';
import { DEMO_ROUTES, type DemoApi } from './contracts/demo.js';
import { ASK_ROUTES, type AskApi } from './contracts/ask.js';
import { CALLS_ROUTES, type CallsApi } from './contracts/calls.js';
import { SITE_ROUTES, type SiteApi } from './contracts/site.js';
import { REPUTATION_ROUTES, type ReputationApi } from './contracts/reputation.js';
import { BOOKING_ROUTES, type BookingApi } from './contracts/booking.js';
import { CONTENT_ROUTES, type ContentApi } from './contracts/content.js';
import { SITE_EDITOR_ROUTES, type SiteEditorApi } from './contracts/siteEditor.js';
import { REVIEW_REQUESTS_ROUTES, type ReviewRequestsApi } from './contracts/reputation.js';
import { SOCIAL_ROUTES, type SocialApi } from './contracts/social.js';
import { CONTENT_CALENDAR_ROUTES, type ContentCalendarApi } from './contracts/contentAutomations.js';
import { VISIBILITY_ROUTES, type VisibilityApi } from './contracts/visibility.js';
import { ADS_ROUTES, type AdsApi } from './contracts/ads.js';
import { REPORTS_ROUTES, type ReportsApi } from './contracts/reports.js';
import { HELP_ROUTES, type HelpApi } from './contracts/help.js';
import { SURVEY_ROUTES, type SurveyApi } from './contracts/survey.js';

interface EmptyApi {}

/**
 * Every API route: key = "METHOD path", value = request shapes and response.
 * The web client is typed from this table; the route modules register every key.
 */
export interface Api extends
  CommonApi,
  AuthApi,
  WhatsappApi,
  StaffApi,
  SettingsApi,
  PushApi,
  AuditApi,
  IntegrationsApi,
  IntegrationToolsApi,
  TeamsApi,
  ConnectorsApi,
  SchedulingApi,
  ChannelsApi,
  CrmApi,
  PatientsApi,
  GateApi,
  InboxApi,
  ActionsApi,
  AssistantApi,
  PlaygroundApi,
  CallbacksApi,
  WaitlistApi,
  TodayApi,
  SuitesApi,
  KnowledgeApi,
  RoutingApi,
  GuardrailsApi,
  WorkflowsApi,
  SetupApi,
  ScenariosApi,
  MacrosApi,
  LanguagesApi,
  ExceptionsApi,
  DailyReportsApi,
  ReferralsApi,
  TreatmentApi,
  DemoApi,
  AskApi,
  CallsApi,
  SiteApi,
  ReputationApi,
  BookingApi,
  ContentApi,
  SiteEditorApi,
  ReviewRequestsApi,
  SocialApi,
  ContentCalendarApi,
  VisibilityApi,
  AdsApi,
  ReportsApi,
  HelpApi,
  SurveyApi,
  EmptyApi {}

export type ApiRoute = keyof Api;

/** Runtime list of every API route (kept in sync with Api by a type check below). */
export const API_ROUTES = [
  ...COMMON_ROUTES,
  ...AUTH_ROUTES,
  ...WHATSAPP_ROUTES,
  ...STAFF_ROUTES,
  ...SETTINGS_ROUTES,
  ...PUSH_ROUTES,
  ...AUDIT_ROUTES,
  ...INTEGRATIONS_ROUTES,
  ...INTEGRATION_TOOLS_ROUTES,
  ...TEAMS_ROUTES,
  ...CONNECTORS_ROUTES,
  ...SCHEDULING_ROUTES,
  ...CHANNELS_ROUTES,
  ...CRM_ROUTES,
  ...PATIENTS_ROUTES,
  ...GATE_ROUTES,
  ...INBOX_ROUTES,
  ...ACTIONS_ROUTES,
  ...ASSISTANT_ROUTES,
  ...PLAYGROUND_ROUTES,
  ...CALLBACKS_ROUTES,
  ...WAITLIST_ROUTES,
  ...TODAY_ROUTES,
  ...SUITES_ROUTES,
  ...KNOWLEDGE_ROUTES,
  ...ROUTING_ROUTES,
  ...GUARDRAILS_ROUTES,
  ...WORKFLOWS_ROUTES,
  ...SETUP_ROUTES,
  ...SCENARIOS_ROUTES,
  ...MACROS_ROUTES,
  ...LANGUAGES_ROUTES,
  ...EXCEPTIONS_ROUTES,
  ...DAILY_REPORTS_ROUTES,
  ...REFERRALS_ROUTES,
  ...TREATMENT_ROUTES,
  ...DEMO_ROUTES,
  ...ASK_ROUTES,
  ...CALLS_ROUTES,
  ...SITE_ROUTES,
  ...REPUTATION_ROUTES,
  ...BOOKING_ROUTES,
  ...CONTENT_ROUTES,
  ...SITE_EDITOR_ROUTES,
  ...REVIEW_REQUESTS_ROUTES,
  ...SOCIAL_ROUTES,
  ...CONTENT_CALENDAR_ROUTES,
  ...VISIBILITY_ROUTES,
  ...ADS_ROUTES,
  ...REPORTS_ROUTES,
  ...HELP_ROUTES,
  ...SURVEY_ROUTES,
] as const satisfies readonly ApiRoute[];

// Fails to compile if a route is in Api but missing from API_ROUTES.
type _MissingRoutes = Exclude<ApiRoute, (typeof API_ROUTES)[number]>;
const _routesComplete: [_MissingRoutes] extends [never] ? true : _MissingRoutes = true;
void _routesComplete;
