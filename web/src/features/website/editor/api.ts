import type { FieldIssue, PageContent, PageDetail, RewriteStyle, SiteEditorApi, SiteTheme } from '@contracts';
import { api, ApiError } from '../../../lib/api';
import type { SitePages } from '../api';

// The editor's server calls (plan FD-68). `EditorClient` is the one place a test stands in for the server: the editor
// takes it as a parameter and defaults to the real calls. Refusals carry the server's code and nothing else.

type Versions = SiteEditorApi['GET /api/site/pages/:id/versions']['res']['versions'];

export interface RewriteRequest {
  page_id: number;
  section_id: string;
  field: string;
  text: string;
  style: RewriteStyle;
}

/** A rewrite: the new text, or why not (the HTTP status, the server's code and the outbound keys of a guardrail refusal). */
export type RewriteResult = { ok: true; text: string } | { ok: false; status: number; code: string; keys: FieldIssue['key'][] };

export interface EditorClient {
  /** the pages list again, after a page is made or archived */
  pages(): Promise<SitePages>;
  detail(id: number): Promise<PageDetail>;
  saveDraft(id: number, body: { content: PageContent; nav_label: string; in_nav: boolean; draft_version: number }): Promise<{ draft_version: number; issues: FieldIssue[] }>;
  publish(id: number, draftVersion: number): Promise<PageDetail>;
  discard(id: number): Promise<PageDetail>;
  versions(id: number): Promise<Versions>;
  restore(id: number, version: number): Promise<PageDetail>;
  createPage(body: { nav_label: string; key: string; copy_of?: number }): Promise<PageDetail>;
  archive(id: number): Promise<void>;
  rewrite(req: RewriteRequest): Promise<RewriteResult>;
  saveTheme(theme: SiteTheme): Promise<SiteTheme>;
}

export const editorClient: EditorClient = {
  pages: () => api('GET /api/site/pages'),
  detail: (id) => api('GET /api/site/pages/:id', { params: { id: String(id) } }),
  saveDraft: (id, body) => api('PUT /api/site/pages/:id/draft', { params: { id: String(id) }, body }),
  publish: (id, draft_version) => api('POST /api/site/pages/:id/publish', { params: { id: String(id) }, body: { draft_version } }),
  discard: (id) => api('POST /api/site/pages/:id/discard', { params: { id: String(id) } }),
  versions: async (id) => (await api('GET /api/site/pages/:id/versions', { params: { id: String(id) } })).versions,
  restore: (id, version) => api('POST /api/site/pages/:id/versions/:version/restore', { params: { id: String(id), version: String(version) } }),
  createPage: (body) => api('POST /api/site/pages', { body }),
  archive: async (id) => {
    await api('DELETE /api/site/pages/:id', { params: { id: String(id) } });
  },
  rewrite: async (req) => {
    try {
      return { ok: true, ...(await api('POST /api/site/rewrite', { body: req })) };
    } catch (err) {
      if (!(err instanceof ApiError)) return { ok: false, status: 0, code: 'network', keys: [] };
      const keys = (err.body as { keys?: unknown } | null)?.keys;
      return { ok: false, status: err.status, code: err.code, keys: Array.isArray(keys) ? (keys as FieldIssue['key'][]) : [] };
    }
  },
  saveTheme: async (theme) => (await api('PUT /api/site/theme', { body: theme })).theme,
};

/** A refused request's code, or `network`: all the console may carry. */
export const failureCode = (err: unknown): string => (err instanceof ApiError ? err.code : 'network');
