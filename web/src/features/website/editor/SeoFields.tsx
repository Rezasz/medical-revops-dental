import type { FieldIssue, PageContent } from '@contracts';
import { EditorField } from './EditorField';
import { problemAt, searchResult, SEO_LIMITS, type EditorAction, type FieldProblem } from './editor';
import type { RewriteDeps } from './RewriteButton';

/**
 * Search & AI listing (plan FD-68): the page's title and description with counters, how a search result would show
 * them, and what the site tells search engines and AI assistants beyond them (FD-67's JSON-LD, not editable here).
 */
export function SeoFields({ seo, host, path, problems, issues, readOnly, deps, dispatch }: {
  seo: PageContent['seo'];
  host: string | null;
  path: string;
  problems: readonly FieldProblem[];
  issues: readonly FieldIssue[];
  readOnly: boolean;
  deps: RewriteDeps | null;
  dispatch(a: EditorAction): void;
}) {
  const result = searchResult(seo, host, path);
  return (
    <div className="editor-card">
      <EditorField
        label="Page title"
        value={seo.title}
        max={SEO_LIMITS.title}
        multiline={false}
        sectionId="seo"
        field="title"
        onChange={(value) => dispatch({ type: 'seo.set', field: 'title', value })}
        disabled={readOnly}
        issues={issues.filter((i) => i.section_id === 'seo' && i.field === 'title')}
        problem={problemAt(problems, 'seo', 'title')}
        deps={deps}
      />
      <EditorField
        label="Description"
        value={seo.description}
        max={SEO_LIMITS.description}
        multiline
        rows={3}
        sectionId="seo"
        field="description"
        onChange={(value) => dispatch({ type: 'seo.set', field: 'description', value })}
        disabled={readOnly}
        issues={issues.filter((i) => i.section_id === 'seo' && i.field === 'description')}
        problem={problemAt(problems, 'seo', 'description')}
        deps={deps}
      />
      <figure className="editor-serp" aria-label="How a search result shows this page">
        <span className="editor-serp__url">{result.url}</span>
        <span className="editor-serp__title">{result.title}</span>
        <span className="editor-serp__desc">{result.description}</span>
      </figure>
      <p className="muted small editor-note">AI assistants and search engines also read your name, address, hours and phone from every page.</p>
    </div>
  );
}
