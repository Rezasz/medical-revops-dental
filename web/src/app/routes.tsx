import { lazy, Suspense, type ReactNode } from 'react';
import { AgentsPage } from '../features/agents';
import { InventoryPage, ListingDetailPage } from '../features/inventory';
import { LeadsRoute } from '../features/leads';
import { MyLeadDetailPage, MyLeadsPage } from '../features/my-leads';
import { PlaybooksPage } from '../features/playbooks';
import { PlaygroundPage } from '../features/playground';
import { SettingsPage } from '../features/settings';
import { Spinner } from '../ui';

// Recharts is most of the bundle; only the admin's Reports tab pays for it.
const ReportsPage = lazy(() => import('../features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })));

export interface RouteDef {
  pattern: string;
  title: string;
  /** title on the desktop split view, where the page shows the list as well */
  deskTitle?: string;
  /** back-arrow target for detail pages */
  back?: string;
  render: (params: Record<string, string>) => ReactNode;
}

export const ADMIN_ROUTES: RouteDef[] = [
  { pattern: '/leads', title: 'Leads', render: () => <LeadsRoute /> },
  { pattern: '/leads/:id', title: 'Lead', deskTitle: 'Leads', back: '/leads', render: (p) => <LeadsRoute id={Number(p.id)} /> },
  { pattern: '/agents', title: 'Agents', render: () => <AgentsPage /> },
  { pattern: '/playbooks', title: 'Playbooks', render: () => <PlaybooksPage /> },
  { pattern: '/inventory', title: 'Inventory', render: () => <InventoryPage /> },
  { pattern: '/inventory/:id', title: 'Listing', back: '/inventory', render: (p) => <ListingDetailPage id={p.id!} /> },
  { pattern: '/reports', title: 'Reports', render: () => (
      <Suspense fallback={<Spinner />}>
        <ReportsPage />
      </Suspense>
    ) },
  { pattern: '/settings', title: 'Settings', render: () => <SettingsPage /> },
  { pattern: '/playground', title: 'Playground', back: '/settings', render: () => <PlaygroundPage /> },
];

export const AGENT_ROUTES: RouteDef[] = [
  { pattern: '/my-leads', title: 'My leads', render: () => <MyLeadsPage /> },
  { pattern: '/my-leads/:id', title: 'Lead', back: '/my-leads', render: (p) => <MyLeadDetailPage id={Number(p.id)} /> },
  { pattern: '/inventory', title: 'Inventory', render: () => <InventoryPage /> },
  { pattern: '/inventory/:id', title: 'Listing', back: '/inventory', render: (p) => <ListingDetailPage id={p.id!} /> },
  { pattern: '/settings', title: 'Settings', render: () => <SettingsPage /> },
];
