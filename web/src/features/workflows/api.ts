import type { RunExitReason, RunState } from '@contracts';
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
