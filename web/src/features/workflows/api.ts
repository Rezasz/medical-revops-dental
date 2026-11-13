import type { CadenceSettings, RunExitReason, RunState, WorkflowsApi } from '@contracts';
import { api } from '../../lib/api';

// The Workflows pages' calls. Every one goes to /api/workflows (FD-44); the practice's name and the scenarios the
// diagram names come from their own features' calls.

export const fetchWorkflows = () => api('GET /api/workflows');

export const fetchWorkflow = (key: string) => api('GET /api/workflows/:key', { params: { key } });

export const fetchLive = (key: string) => api('GET /api/workflows/:key/live', { params: { key } });

export const fetchRuns = (key: string, query: { step?: string; state?: RunState; exit?: RunExitReason; before?: string }) =>
  api('GET /api/workflows/:key/runs', { params: { key }, query });

/** The cadence's own settings as stored: no body but an empty one. */
export const previewWorkflow = (key: string) => api('POST /api/workflows/:key/preview', { params: { key }, body: {} });

export const setWorkflowStatus = (key: string, body: { status: 'on' | 'off'; preview_token?: string }) =>
  api('POST /api/workflows/:key/status', { params: { key }, body });

export const workflowPath = (key: string): string => `/workflows/${encodeURIComponent(key)}`;

// FD-46: the Runs, Settings and New workflow calls.

export const pauseRun = (id: number) => api('POST /api/workflows/runs/:id/pause', { params: { id: String(id) } });

export const resumeRun = (id: number) => api('POST /api/workflows/runs/:id/resume', { params: { id: String(id) } });

export const stopRun = (id: number) => api('POST /api/workflows/runs/:id/stop', { params: { id: String(id) } });

/** The draft's settings, for the preview a save of an on workflow shows. */
export const previewSettings = (key: string, settings: CadenceSettings) => api('POST /api/workflows/:key/preview', { params: { key }, body: { settings } });

export const saveWorkflow = (key: string, body: WorkflowsApi['PUT /api/workflows/:key']['body']) => api('PUT /api/workflows/:key', { params: { key }, body });

export const createWorkflow = (body: WorkflowsApi['POST /api/workflows']['body']) => api('POST /api/workflows', { body });

export const archiveWorkflow = (key: string) => api('POST /api/workflows/:key/archive', { params: { key } });

/** FD-104: the lifecycle map, read when its tab opens. */
export const fetchLifecycle = () => api('GET /api/workflows/lifecycle');

export const fetchAudiences = () => api('GET /api/workflows/audiences');
