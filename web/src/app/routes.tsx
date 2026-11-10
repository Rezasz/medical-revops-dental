import { lazy, Suspense, type ReactNode } from 'react';
import { AuditLogPage } from '../features/audit';
import { LeadsRoute } from '../features/leads';
import { MyLeadDetailPage, MyLeadsPage } from '../features/my-leads';
import { PatientsRoute } from '../features/patients';
import { PatientPage } from '../features/patients/PatientPage';
import { PlaybooksPage } from '../features/playbooks';
import { PlaygroundPage } from '../features/playground';
import { SchedulePage } from '../features/schedule';
import { SettingsPage } from '../features/settings';
import { StaffPage } from '../features/staff';
import { Spinner } from '../ui';

// Recharts is most of the bundle; only the admin's Reports page pays for it.
const ReportsPage = lazy(() => import('../features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })));

function ReportsRoute() {
  return (
    <Suspense fallback={<Spinner />}>
      <ReportsPage />
    </Suspense>
  );
}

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
  { pattern: '/leads', title: 'Inbox', render: () => <LeadsRoute /> },
  { pattern: '/leads/:id', title: 'Lead', deskTitle: 'Inbox', back: '/leads', render: (p) => <LeadsRoute id={Number(p.id)} /> },
  { pattern: '/patients', title: 'Patients', render: () => <PatientsRoute /> },
  { pattern: '/patients/:id', title: 'Patient', back: '/patients', render: (p) => <PatientPage id={p.id ?? ''} /> },
  { pattern: '/staff', title: 'Team', render: () => <StaffPage /> },
  { pattern: '/playbooks', title: 'Playbooks', render: () => <PlaybooksPage /> },
  { pattern: '/reports', title: 'Reports', render: () => <ReportsRoute /> },
  { pattern: '/settings', title: 'Setup & settings', render: () => <SettingsPage /> },
  { pattern: '/settings/schedule', title: 'Schedule', render: () => <SchedulePage /> },
  { pattern: '/playground', title: 'Playground', render: () => <PlaygroundPage /> },
  { pattern: '/audit', title: 'Audit log', render: () => <AuditLogPage /> },
];

export const STAFF_ROUTES: RouteDef[] = [
  { pattern: '/my-leads', title: 'My inbox', render: () => <MyLeadsPage /> },
  { pattern: '/my-leads/:id', title: 'Lead', back: '/my-leads', render: (p) => <MyLeadDetailPage id={Number(p.id)} /> },
  { pattern: '/patients', title: 'Patients', render: () => <PatientsRoute /> },
  { pattern: '/patients/:id', title: 'Patient', back: '/patients', render: (p) => <PatientPage id={p.id ?? ''} /> },
  { pattern: '/settings', title: 'Setup & settings', render: () => <SettingsPage /> },
];
