// @vitest-environment jsdom
// The patient's calls section is the one fetch every patient page section shares (FD-65): it reads once when it opens,
// because each read writes one `patient.view`. The stub below counts the GETs; the component and its effect make them.
import type { CallListItem, CallsApi } from '@contracts';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PatientCalls } from './PatientCalls';

type Listing = CallsApi['GET /api/calls']['res'];

const call = (over: Partial<CallListItem>): CallListItem => ({
  id: 901,
  direction: 'inbound',
  after_hours: false,
  started_at: '2026-11-02T17:30:00.000Z',
  state: 'ended',
  caller: '+16025550142',
  patient_id: null,
  patient_name: null,
  identity: 'verified',
  handled_by: 'agent',
  handoff_team: null,
  outcome: 'booked',
  duration_s: 134,
  summary: 'Booked a cleaning.',
  conversation_id: 70,
  ...over,
});

const STATS: Listing['stats'] = {
  from: '2026-11-02',
  to: '2026-11-02',
  calls: 0,
  inbound: 0,
  outbound: 0,
  agent_answered: 0,
  staff_answered: 0,
  agent_pct: null,
  booked: 0,
  new_patients: 0,
  moved: 0,
  handed_off: 0,
  urgent: 0,
  missed: 0,
  voicemails: 0,
  after_hours: 0,
  by_outcome: { booked: 0, rescheduled: 0, new_patient_booked: 0, handed_off: 0, urgent_handoff: 0, voicemail: 0, missed: 0, no_answer: 0, answered: 0 },
  by_hour: [],
};

// Each patient has one call with its own outcome, so a patient's rows are told apart by their tag.
const CALLS: Record<string, CallListItem> = {
  'pt-ada': call({ id: 901, patient_id: 'pt-ada', outcome: 'booked' }),
  'pt-ben': call({ id: 902, patient_id: 'pt-ben', outcome: 'voicemail', handled_by: null, duration_s: null }),
};

let gets: string[] = [];

beforeEach(() => {
  gets = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'GET') gets.push(url);
      // A section whose loader is new on every render reads again from its own effect, so `render` never returns and the
      // worker dies on its heap limit. Cut that loop at the fourth read: the tests then end on their own `expect`.
      if (gets.length > 3) {
        cleanup();
        return new Promise<Response>(() => {});
      }
      const id = new URL(url, 'http://localhost').searchParams.get('patient_id') ?? '';
      const row = CALLS[id];
      const body: Listing = { calls: row ? [row] : [], next_before: null, stats: STATS };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PatientCalls', () => {
  it("the patient's calls section fetches once when it opens", async () => {
    render(<PatientCalls patientId="pt-ada" />);
    expect(await screen.findByText('Booked')).not.toBeNull();
    expect(gets).toEqual(['/api/calls?patient_id=pt-ada']);
    expect(gets.length).toBe(1);
  });

  it('it fetches again for another patient, and not on a re-render', async () => {
    const view = render(<PatientCalls patientId="pt-ada" />);
    expect(await screen.findByText('Booked')).not.toBeNull();
    expect(gets.length).toBe(1);

    // The same patient in a new element: the section re-renders and must not read again.
    view.rerender(<PatientCalls patientId="pt-ada" />);
    expect(screen.queryByText('Booked')).not.toBeNull();
    expect(gets.length).toBe(1);

    // Another patient: one more read, and that patient's rows replace the first's.
    view.rerender(<PatientCalls patientId="pt-ben" />);
    expect(await screen.findByText('Voicemail')).not.toBeNull();
    expect(gets.length).toBe(2);
    expect(gets[1]).toBe('/api/calls?patient_id=pt-ben');
    expect(screen.queryByText('Booked')).toBeNull();
  });
});
