import type { ReactNode } from 'react';
import { AgentsPage } from '../features/agents';
import { LeadDetailPage, LeadsPage } from '../features/leads';
import { MyLeadDetailPage, MyLeadsPage } from '../features/my-leads';
import { PlaybooksPage } from '../features/playbooks';
import { ReportsPage } from '../features/reports';
import { SettingsPage } from '../features/settings';

export interface RouteDef {
  pattern: string;
  title: string;
  /** back-arrow target for detail pages */
  back?: string;
  render: (params: Record<string, string>) => ReactNode;
}

export const ADMIN_ROUTES: RouteDef[] = [
  { pattern: '/leads', title: 'Leads', render: () => <LeadsPage /> },
  { pattern: '/leads/:id', title: 'Lead', back: '/leads', render: (p) => <LeadDetailPage id={Number(p.id)} /> },
  { pattern: '/agents', title: 'Agents', render: () => <AgentsPage /> },
  { pattern: '/playbooks', title: 'Playbooks', render: () => <PlaybooksPage /> },
  { pattern: '/reports', title: 'Reports', render: () => <ReportsPage /> },
  { pattern: '/settings', title: 'Settings', render: () => <SettingsPage /> },
];

export const AGENT_ROUTES: RouteDef[] = [
  { pattern: '/my-leads', title: 'My leads', render: () => <MyLeadsPage /> },
  { pattern: '/my-leads/:id', title: 'Lead', back: '/my-leads', render: (p) => <MyLeadDetailPage id={Number(p.id)} /> },
  { pattern: '/settings', title: 'Settings', render: () => <SettingsPage /> },
];
