import { lazy, Suspense, type ReactNode } from 'react';
import { AssistantPage } from '../features/ask/AssistantPage';
import { AssistantSetupPage } from '../features/assistant-setup';
import { AuditLogPage } from '../features/audit';
import { CallsPage } from '../features/calls';
import { GuardrailsPage } from '../features/guardrails';
import { InboxRoute } from '../features/inbox';
import { KnowledgeDocPage, KnowledgePage } from '../features/knowledge';
import { InboxSettingsPage } from '../features/inbox-settings';
import { PatientsRoute } from '../features/patients';
import { PatientPage } from '../features/patients/PatientPage';
import { PlaygroundPage } from '../features/playground';
import { ReputationPage } from '../features/reputation';
import { ScenariosPage } from '../features/scenarios';
import { SchedulePage } from '../features/schedule';
import { SettingsPage } from '../features/settings';
import { StaffPage } from '../features/staff';
import { TestsPage } from '../features/suites';
import { TodayPage } from '../features/today';
import { WorkflowsPage } from '../features/workflows';
import { WorkflowPage } from '../features/workflows/WorkflowPage';
import { WebsitePage } from '../features/website';
import { ContentPage } from '../features/content';
import { CampaignsPage } from '../features/campaigns';
import { IntegrationsPage } from '../features/integrations';
import { SetupPage } from '../features/setup';
import { HelpArticlePage } from '../features/help/Article';
import { HelpPage } from '../features/help';
import { Spinner } from '../ui';
import { MorePage } from './More';
const ReportsPage = lazy(() => import('../features/reports').then((m) => ({ default: m.ReportsPage })));

export interface RouteDef {
  pattern: string;
  title: string;
  /** title on the desktop split view, where the page shows the list as well */
  deskTitle?: string;
  /** back-arrow target for detail pages */
  back?: string;
  render: (params: Record<string, string>) => ReactNode;
}

// One route per line, trailing commas: these lists merge with git's union driver.
export const ADMIN_ROUTES: RouteDef[] = [
  { pattern: '/inbox', title: 'Inbox', render: () => <InboxRoute /> },
  { pattern: '/inbox/:id', title: 'Inbox', render: (p) => <InboxRoute id={p.id ?? ''} /> },
  { pattern: '/calls', title: 'Calls', render: () => <CallsPage /> },
  { pattern: '/patients', title: 'Patients', render: () => <PatientsRoute /> },
  { pattern: '/patients/:id', title: 'Patient', back: '/patients', render: (p) => <PatientPage id={p.id ?? ''} /> },
  { pattern: '/assistant', title: 'Ask AI', render: () => <AssistantPage /> },
  { pattern: '/staff', title: 'Team', render: () => <StaffPage /> },
  { pattern: '/settings', title: 'Setup & settings', render: () => <SettingsPage /> },
  { pattern: '/settings/schedule', title: 'Schedule', render: () => <SchedulePage /> },
  { pattern: '/settings/inbox', title: 'Inbox settings', render: () => <InboxSettingsPage /> },
  { pattern: '/audit', title: 'Audit log', render: () => <AuditLogPage /> },
  { pattern: '/assistant/setup', title: 'Setup', render: () => <AssistantSetupPage /> },
  { pattern: '/assistant/guardrails', title: 'Guardrails', render: () => <GuardrailsPage /> },
  { pattern: '/playground', title: 'Playground', render: () => <PlaygroundPage /> },
  { pattern: '/assistant/tests', title: 'Tests', render: () => <TestsPage /> },
  { pattern: '/today', title: 'Today', render: () => <TodayPage /> },
  { pattern: '/assistant/knowledge', title: 'Knowledge', render: () => <KnowledgePage /> },
  { pattern: '/assistant/knowledge/:id', title: 'Knowledge', back: '/assistant/knowledge', render: (p) => <KnowledgeDocPage id={p.id ?? ''} /> },
  { pattern: '/assistant/scenarios', title: 'Scenarios', render: () => <ScenariosPage /> },
  { pattern: '/assistant/scenarios/:key', title: 'Scenarios', back: '/assistant/scenarios', render: (p) => <ScenariosPage scenarioKey={p.key ?? ''} /> },
  { pattern: '/workflows', title: 'Workflows', render: () => <WorkflowsPage /> },
  { pattern: '/workflows/:key', title: 'Workflows', back: '/workflows', render: (p) => <WorkflowPage workflowKey={p.key ?? ''} /> },
  { pattern: '/website', title: 'Website', render: () => <WebsitePage /> },
  { pattern: '/reputation', title: 'Reputation', render: () => <ReputationPage /> },
  { pattern: '/reputation/:tab', title: 'Reputation', render: (p) => <ReputationPage tab={p.tab ?? ''} /> },
  { pattern: '/content', title: 'Content', render: () => <ContentPage /> },
  { pattern: '/content/:tab', title: 'Content', render: (p) => <ContentPage tab={p.tab ?? ''} /> },
  { pattern: '/campaigns', title: 'Campaigns', render: () => <CampaignsPage /> },
  { pattern: '/campaigns/:tab', title: 'Campaigns', render: (p) => <CampaignsPage tab={p.tab ?? ''} /> },
  { pattern: '/settings/integrations', title: 'Integrations', render: () => <IntegrationsPage /> },
  { pattern: '/reports', title: 'Reports', render: () => <Suspense fallback={<Spinner />}><ReportsPage /></Suspense> },
  { pattern: '/more', title: 'More', render: () => <MorePage /> },
  { pattern: '/setup', title: 'Setup checklist', render: () => <SetupPage /> },
  { pattern: '/help', title: 'Help', render: () => <HelpPage /> },
  { pattern: '/help/:slug', title: 'Help', back: '/help', render: (p) => <HelpArticlePage slug={p.slug ?? ''} /> },
];

export const STAFF_ROUTES: RouteDef[] = [
  { pattern: '/inbox', title: 'Inbox', render: () => <InboxRoute /> },
  { pattern: '/inbox/:id', title: 'Inbox', render: (p) => <InboxRoute id={p.id ?? ''} /> },
  { pattern: '/calls', title: 'Calls', render: () => <CallsPage /> },
  { pattern: '/patients', title: 'Patients', render: () => <PatientsRoute /> },
  { pattern: '/patients/:id', title: 'Patient', back: '/patients', render: (p) => <PatientPage id={p.id ?? ''} /> },
  { pattern: '/assistant', title: 'Ask AI', render: () => <AssistantPage /> },
  { pattern: '/settings', title: 'Setup & settings', render: () => <SettingsPage /> },
  { pattern: '/assistant/setup', title: 'Setup', render: () => <AssistantSetupPage /> },
  { pattern: '/assistant/guardrails', title: 'Guardrails', render: () => <GuardrailsPage /> },
  { pattern: '/playground', title: 'Playground', render: () => <PlaygroundPage /> },
  { pattern: '/assistant/tests', title: 'Tests', render: () => <TestsPage /> },
  { pattern: '/today', title: 'Today', render: () => <TodayPage /> },
  { pattern: '/assistant/knowledge', title: 'Knowledge', render: () => <KnowledgePage /> },
  { pattern: '/assistant/knowledge/:id', title: 'Knowledge', back: '/assistant/knowledge', render: (p) => <KnowledgeDocPage id={p.id ?? ''} /> },
  { pattern: '/assistant/scenarios', title: 'Scenarios', render: () => <ScenariosPage /> },
  { pattern: '/assistant/scenarios/:key', title: 'Scenarios', back: '/assistant/scenarios', render: (p) => <ScenariosPage scenarioKey={p.key ?? ''} /> },
  { pattern: '/workflows', title: 'Workflows', render: () => <WorkflowsPage /> },
  { pattern: '/workflows/:key', title: 'Workflows', back: '/workflows', render: (p) => <WorkflowPage workflowKey={p.key ?? ''} /> },
  { pattern: '/website', title: 'Website', render: () => <WebsitePage /> },
  { pattern: '/reputation', title: 'Reputation', render: () => <ReputationPage /> },
  { pattern: '/reputation/:tab', title: 'Reputation', render: (p) => <ReputationPage tab={p.tab ?? ''} /> },
  { pattern: '/content', title: 'Content', render: () => <ContentPage /> },
  { pattern: '/content/:tab', title: 'Content', render: (p) => <ContentPage tab={p.tab ?? ''} /> },
  { pattern: '/campaigns', title: 'Campaigns', render: () => <CampaignsPage /> },
  { pattern: '/campaigns/:tab', title: 'Campaigns', render: (p) => <CampaignsPage tab={p.tab ?? ''} /> },
  { pattern: '/reports', title: 'Reports', render: () => <Suspense fallback={<Spinner />}><ReportsPage /></Suspense> },
  { pattern: '/more', title: 'More', render: () => <MorePage /> },
  { pattern: '/help', title: 'Help', render: () => <HelpPage /> },
  { pattern: '/help/:slug', title: 'Help', back: '/help', render: (p) => <HelpArticlePage slug={p.slug ?? ''} /> },
];
