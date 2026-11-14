import type {
  CheckResult,
  IntegrationCatalog,
  IntegrationCreateRequest,
  IntegrationToolCallResponse,
  IntegrationToolsResponse,
  IntegrationView,
  ModelChoices,
  ModelsView,
  ModelTask,
  ToolsView,
} from '@contracts';
import { api, ApiError } from '../../lib/api';
import { refusalLabel } from './model';

// The Integrations screen's server calls (FD-83): FD-11's rows, the screen's own routes, and FD-92's read tools.

export const integrationsApi = {
  catalog: (): Promise<IntegrationCatalog> => api('GET /api/integrations/catalog'),
  list: async (): Promise<IntegrationView[]> => (await api('GET /api/integrations')).integrations,
  create: (body: IntegrationCreateRequest): Promise<IntegrationView> => api('POST /api/integrations', { body }),
  saveConfig: (id: number, config: Record<string, unknown>): Promise<IntegrationView> =>
    api('PATCH /api/integrations/:id', { params: { id: String(id) }, body: { config } }),
  setSecret: (id: number, name: string, value: string): Promise<null> =>
    api('PUT /api/integrations/:id/secrets/:name', { params: { id: String(id), name }, body: { value } }),
  clearSecret: (id: number, name: string): Promise<null> => api('DELETE /api/integrations/:id/secrets/:name', { params: { id: String(id), name } }),
  setEnabled: (id: number, on: boolean): Promise<IntegrationView> =>
    on ? api('POST /api/integrations/:id/enable', { params: { id: String(id) } }) : api('POST /api/integrations/:id/disable', { params: { id: String(id) } }),
  test: (id: number): Promise<IntegrationView> => api('POST /api/integrations/:id/test', { params: { id: String(id) } }),
  models: (): Promise<ModelsView> => api('GET /api/integrations/models'),
  saveModels: (body: Partial<ModelChoices>): Promise<ModelsView> => api('PUT /api/integrations/models', { body }),
  checkModel: (task: ModelTask): Promise<CheckResult> => api('POST /api/integrations/models/check', { body: { task } }),
  tools: (id: number): Promise<ToolsView> => api('GET /api/integrations/:id/tools', { params: { id: String(id) } }),
  syncTools: (id: number): Promise<ToolsView> => api('POST /api/integrations/:id/tools/sync', { params: { id: String(id) } }),
  setTool: (id: number, tool: string, allowed: boolean): Promise<ToolsView> =>
    api('PUT /api/integrations/:id/tools/:tool', { params: { id: String(id), tool }, body: { allowed } }),
  readTools: (): Promise<IntegrationToolsResponse> => api('GET /api/integrations/tools'),
  callTool: (name: string, args: Record<string, unknown>): Promise<IntegrationToolCallResponse> =>
    api('POST /api/integrations/tools/call', { body: { name, arguments: args } }),
};

/**
 * The words for a refused Check, Test or Sync: its code through the class table, never the server's message. Other
 * refusals (a bad URL, a taken name) carry the server's own fixed copy, which names no secret.
 */
export function refusalWords(err: unknown): string {
  if (err instanceof ApiError) return refusalLabel(err.code);
  return refusalLabel('unavailable');
}
