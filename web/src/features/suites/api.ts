import type { CaseExpectations, LanguageCode } from '@contracts';
import { api } from '../../lib/api';

// The Tests page's calls, and the Playground's Save as test case. Every one goes to /api/tests.

const id = (n: number) => ({ id: String(n) });

export const fetchOptions = () => api('GET /api/tests/options');

export const fetchSuites = () => api('GET /api/tests/suites');

export const createSuite = (body: { name: string; lang: LanguageCode | null }) => api('POST /api/tests/suites', { body });

export const updateSuite = (suiteId: number, body: { name: string; lang: LanguageCode | null; case_ids: number[] }) =>
  api('PUT /api/tests/suites/:id', { params: id(suiteId), body });

export const deleteSuite = (suiteId: number) => api('DELETE /api/tests/suites/:id', { params: id(suiteId) });

export const fetchCases = () => api('GET /api/tests/cases');

export const saveCase = (body: { session_id: number; title: string; expect: CaseExpectations; suite_id?: number | null }) => api('POST /api/tests/cases', { body });

export const updateCase = (caseId: number, body: { title: string; expect: CaseExpectations }) => api('PUT /api/tests/cases/:id', { params: id(caseId), body });

export const deleteCase = (caseId: number) => api('DELETE /api/tests/cases/:id', { params: id(caseId) });

export const fetchRuns = (suiteId: number) => api('GET /api/tests/suites/:id/runs', { params: id(suiteId) });

export const startRun = (suiteId: number) => api('POST /api/tests/suites/:id/runs', { params: id(suiteId) });

export const fetchRun = (runId: number) => api('GET /api/tests/runs/:id', { params: id(runId) });

export const stopRun = (runId: number) => api('POST /api/tests/runs/:id/stop', { params: id(runId) });
