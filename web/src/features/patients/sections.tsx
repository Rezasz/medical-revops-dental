import type { ReactNode } from 'react';
import { PatientCalls } from '../calls/PatientCalls';
import { ReferralsSection } from '../referrals/ReferralsSection';
import { Balance } from './sections/Balance';
import { Conversations } from './sections/Conversations';
import { Plans } from './sections/Plans';
import { Visits } from './sections/Visits';

export interface PatientSection {
  id: string;
  render: (patientId: string) => ReactNode;
}

// The patient page's sections, top to bottom. One entry per line, trailing commas: this list merges with git's union
// driver, and later tasks (calls, workflow runs, tasks, notes, activity, referrals) each add their own line.
export const PATIENT_SECTIONS: PatientSection[] = [
  { id: 'visits', render: (id) => <Visits patientId={id} /> },
  { id: 'plans', render: (id) => <Plans patientId={id} /> },
  { id: 'balance', render: () => <Balance /> },
  { id: 'conversations', render: (id) => <Conversations patientId={id} /> },
  { id: 'calls', render: (id) => <PatientCalls patientId={id} /> },
  { id: 'referrals', render: (id) => <ReferralsSection patientId={id} /> },
];
