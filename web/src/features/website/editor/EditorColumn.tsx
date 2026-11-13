import type { FieldIssue, PageDetail, SitePageSummary } from '@contracts';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { serverNowMs } from '../../../lib/clock';
import { Button, Field, Notice, SectionLabel, Segmented, Spinner, Toast, Toggle } from '../../../ui';
import { Preview } from '../Preview';
import type { PreviewMode } from '../model';
import { failureCode, type EditorClient } from './api';
import { ConfirmSheet } from './Confirm';
import {
  counter,
  editorStatus,
  fieldProblems,
  hasChanges,
  initSession,
  isDirty,
  issueText,
  isValid,
  nextSectionId,
  NAV_LABEL_MAX,
  reduceSession,
  sectionName,
  type EditorAction,
  type Session,
} from './editor';
import type { RewriteDeps } from './RewriteButton';
import { SectionFields } from './SectionFields';
import { SectionList } from './SectionList';
import { SeoFields } from './SeoFields';
import { VersionsSheet } from './VersionsSheet';
import './editor.css';

/** The page's list row, as the editor sees it now (the list's `state` can lag after a discard or a restore). */
export interface SummaryPatch {
  id: number;
  state: SitePageSummary['state'];
  nav_label: string;
  in_nav: boolean;
  published_at: string | null;
  published_by: string | null;
}

/** Autosave waits this long after the last change. */
const AUTOSAVE_MS = 1500;

type SaveResult = { ok: true; version: number; issues: FieldIssue[] } | { ok: false };

const MODES: { value: PreviewMode; label: string }[] = [
  { value: 'desktop', label: 'Desktop' },
  { value: 'mobile', label: 'Mobile' },
];

function Editing({ detail, host, admin, client, reloadKey, onSummary, onReload, onArchived }: {
  detail: PageDetail;
  host: string | null;
  admin: boolean;
  client: EditorClient;
  reloadKey: number;
  onSummary(p: SummaryPatch): void;
  onReload(): void;
  onArchived(): void;
}) {
  const readOnly = !admin;
  const [s, dispatch] = useReducer(reduceSession, detail, initSession);
  const sRef = useRef<Session>(s);
  sRef.current = s;
  const [selectedId, setSelectedId] = useState(detail.draft.sections[0]?.id ?? '');
  const [mode, setMode] = useState<PreviewMode>('desktop');
  const [previewRev, setPreviewRev] = useState(0);
  const [published, setPublished] = useState({ at: detail.page.published_at, by: detail.page.published_by });
  const [busy, setBusy] = useState<'publish' | 'discard' | 'archive' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noModel, setNoModel] = useState(false);
  const [confirm, setConfirm] = useState<'publish' | 'discard' | 'archive' | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; undo: boolean } | null>(null);

  const problems = useMemo(() => fieldProblems(s.content), [s.content]);
  const changes = hasChanges(s);
  const isPublished = s.published !== null;
  const section = s.content.sections.find((x) => x.id === selectedId) ?? s.content.sections[0];

  // ── saving ──
  const inFlight = useRef<Promise<SaveResult> | null>(null);
  const save = useCallback((): Promise<SaveResult> => {
    const pending = inFlight.current;
    if (pending) return pending.then(() => save());
    const cur = sRef.current;
    if (cur.status === 'stale') return Promise.resolve({ ok: false });
    if (!isDirty(cur)) return Promise.resolve({ ok: true, version: cur.version, issues: cur.issues });
    if (!isValid(cur)) return Promise.resolve({ ok: false });
    dispatch({ type: 'save.start' });
    const run: Promise<SaveResult> = client
      .saveDraft(detail.page.id, { content: cur.content, nav_label: cur.nav_label.trim(), in_nav: cur.in_nav, draft_version: cur.version })
      .then(
        (res): SaveResult => {
          dispatch({ type: 'save.ok', version: res.draft_version, issues: res.issues });
          setPreviewRev((n) => n + 1);
          return { ok: true, version: res.draft_version, issues: res.issues };
        },
        (err: unknown): SaveResult => {
          const code = failureCode(err);
          console.warn('website save failed', code);
          dispatch({ type: 'save.fail', code });
          return { ok: false };
        },
      )
      .finally(() => {
        inFlight.current = null;
      });
    inFlight.current = run;
    return run;
  }, [client, detail.page.id]);

  useEffect(() => {
    if (!s.autosave) return;
    const t = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [s.autosave, s.rev, save]);

  // ── the list row follows what the editor knows ──
  const state: SitePageSummary['state'] = !isPublished ? 'unpublished' : changes ? 'draft_changes' : 'published';
  useEffect(() => {
    onSummary({ id: detail.page.id, state, nav_label: s.nav_label.trim() === '' ? detail.page.nav_label : s.nav_label.trim(), in_nav: s.in_nav, published_at: published.at, published_by: published.by });
  }, [onSummary, detail.page.id, detail.page.nav_label, state, s.nav_label, s.in_nav, published.at, published.by]);

  // ── editing ──
  const edit = useCallback(
    (action: EditorAction) => {
      const cur = sRef.current.content;
      if (action.type === 'section.add' && cur.sections.length < 12) setSelectedId(nextSectionId(cur));
      if (action.type === 'section.remove' && action.id === selectedId) {
        const at = cur.sections.findIndex((x) => x.id === action.id);
        const next = cur.sections[at + 1] ?? cur.sections[at - 1];
        if (next && cur.sections.length > 1) setSelectedId(next.id);
      }
      dispatch({ type: 'edit', action });
    },
    [selectedId],
  );

  // Read-only people see the rewrite buttons too, switched off with every other control.
  const deps: RewriteDeps = {
    client,
    pageId: detail.page.id,
    flush: async () => (await save()).ok,
    noModel,
    onNoModel: () => setNoModel(true),
    onApply: (id, field, value) => {
      dispatch({ type: 'rewrite', id, field, value });
      setToast({ text: 'Field rewritten.', undo: true });
    },
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey && sRef.current.undo !== null) {
      e.preventDefault();
      dispatch({ type: 'undo' });
      setToast(null);
    }
  };

  // ── publish, discard, archive ──
  const loadDetail = (d: PageDetail) => {
    dispatch({ type: 'load', detail: d });
    setPublished({ at: d.page.published_at, by: d.page.published_by });
    setPreviewRev((n) => n + 1);
  };

  const refused = (what: string, err: unknown) => {
    const code = failureCode(err);
    console.warn(`website ${what} failed`, code);
    if (code === 'stale') dispatch({ type: 'save.fail', code });
    else setNote(code === 'unchanged' ? 'There is nothing new to publish.' : `Couldn't ${what}. Try again.`);
  };

  const publish = async (confirmed: boolean) => {
    setBusy('publish');
    setNote(null);
    try {
      const saved = await save();
      if (!saved.ok) return;
      if (!confirmed && saved.issues.length > 0) {
        setConfirm('publish');
        return;
      }
      setConfirm(null);
      try {
        loadDetail(await client.publish(detail.page.id, saved.version));
        setToast({ text: 'Published.', undo: false });
      } catch (err) {
        refused('publish', err);
      }
    } finally {
      setBusy(null);
    }
  };

  const discard = async () => {
    setBusy('discard');
    setNote(null);
    try {
      loadDetail(await client.discard(detail.page.id));
      setConfirm(null);
    } catch (err) {
      refused('discard', err);
      setConfirm(null);
    } finally {
      setBusy(null);
    }
  };

  const archive = async () => {
    setBusy('archive');
    try {
      await client.archive(detail.page.id);
      setConfirm(null);
      onArchived();
    } catch (err) {
      refused('archive', err);
      setConfirm(null);
    } finally {
      setBusy(null);
    }
  };

  const status = editorStatus(
    { published: isPublished, changes, dirty: isDirty(s), saving: s.status === 'saving', savedNow: s.rev > 0 && s.rev === s.savedRev, page: { published_at: published.at, published_by: published.by } },
    serverNowMs(),
  );
  const previewPage: SitePageSummary = { ...detail.page, state, nav_label: s.nav_label.trim() === '' ? detail.page.nav_label : s.nav_label.trim() };
  const issuesNow = s.issues;
  const stale = s.status === 'stale';
  const navCount = counter(s.nav_label, NAV_LABEL_MAX);
  const canPublish = !readOnly && changes && !stale && isValid(s) && busy === null && s.status !== 'saving';
  const home = detail.page.key === 'home';

  return (
    <section className="website-editor" aria-label={`Editor for ${previewPage.nav_label}`} onKeyDown={onKeyDown}>
      <header className="website-editor__head">
        <div className="website-editor__text">
          <h2 className="website-editor__title">Editing · {previewPage.nav_label}</h2>
          <span className="muted small" role="status">
            {status}
          </span>
        </div>
        <div className="website-editor__actions">
          <Segmented label="Preview width" value={mode} onChange={setMode} options={MODES} />
          <Button variant="secondary" small onClick={() => setVersionsOpen(true)}>
            Versions
          </Button>
          <Button variant="secondary" small disabled={readOnly || !isPublished || !changes || busy !== null} onClick={() => setConfirm('discard')}>
            Discard
          </Button>
          <Button small busy={busy === 'publish'} disabled={!canPublish} onClick={() => void publish(false)}>
            {changes ? 'Publish' : 'Published'}
          </Button>
        </div>
      </header>

      {readOnly && <Notice>Only an admin can edit the website.</Notice>}
      {s.notice !== null && (
        <Notice tone={stale ? 'error' : 'warn'}>
          {s.notice}{' '}
          {stale && (
            <button type="button" className="editor-link" onClick={onReload}>
              Reload
            </button>
          )}
        </Notice>
      )}
      {note !== null && <Notice tone="warn">{note}</Notice>}

      <div className="website-editor__body">
        <div className="website-editor__fields">
          <SectionLabel>Sections</SectionLabel>
          <SectionList content={s.content} selectedId={section?.id ?? ''} onSelect={setSelectedId} readOnly={readOnly} issues={issuesNow} problems={problems} dispatch={edit} />
          {section !== undefined && (
            <>
              <SectionLabel>{sectionName(s.content, section.id)}</SectionLabel>
              <fieldset className="editor-fieldset" disabled={readOnly}>
                <legend className="sr-only">Fields of the chosen section</legend>
                <SectionFields section={section} problems={problems} issues={issuesNow} readOnly={readOnly} deps={deps} dispatch={edit} />
              </fieldset>
              <p className="muted small editor-note">AI rewrites follow your guardrails — no prices or clinical promises.</p>
            </>
          )}
          <SectionLabel>Search &amp; AI listing</SectionLabel>
          <SeoFields seo={s.content.seo} host={host} path={detail.page.path} problems={problems} issues={issuesNow} readOnly={readOnly} deps={deps} dispatch={edit} />
          <SectionLabel>Page</SectionLabel>
          <div className="editor-card">
            <Field
              label="Name in the menu"
              value={s.nav_label}
              maxLength={NAV_LABEL_MAX + 20}
              disabled={readOnly}
              error={s.nav_label.trim() === '' ? 'This can’t be empty.' : navCount.tone === 'over' ? 'Too long: the page can’t be saved until it fits.' : null}
              onChange={(nav_label) => dispatch({ type: 'meta', nav_label })}
            />
            <Toggle checked={s.in_nav} disabled={readOnly || home} onChange={(in_nav) => dispatch({ type: 'meta', in_nav })} label="Show in the site menu" />
            <div className="btn-row">
              <Button variant="danger" small disabled={readOnly || home || busy !== null} title={home ? 'Home cannot be archived' : undefined} onClick={() => setConfirm('archive')}>
                Archive page
              </Button>
            </div>
            {home && <p className="muted small editor-note">Home cannot be archived.</p>}
          </div>
        </div>
        <div className="website-editor__preview">
          <Preview page={previewPage} host={host} mode={mode} onModeChange={setMode} rev={`${previewRev}:${reloadKey}`} bare />
        </div>
      </div>

      <ConfirmSheet
        open={confirm === 'publish'}
        title="Publish with a warning?"
        confirmLabel="Publish anyway"
        busy={busy === 'publish'}
        onConfirm={() => void publish(true)}
        onClose={() => setConfirm(null)}
      >
        <p>This page has text the assistant will never repeat. You can still publish it.</p>
        <ul className="editor-issues">
          {issuesNow.map((i) => (
            <li key={`${i.section_id}.${i.field}.${i.key}`}>
              {i.section_id === 'seo' ? 'Search & AI listing' : sectionName(s.content, i.section_id) || i.section_id} · {i.field}
              <span className="muted small"> — {issueText(i.key)}</span>
            </li>
          ))}
        </ul>
      </ConfirmSheet>
      <ConfirmSheet open={confirm === 'discard'} title="Discard your changes?" confirmLabel="Discard changes" danger busy={busy === 'discard'} onConfirm={() => void discard()} onClose={() => setConfirm(null)}>
        <p>The draft goes back to the published page. The live site does not change.</p>
      </ConfirmSheet>
      <ConfirmSheet open={confirm === 'archive'} title="Archive this page?" confirmLabel="Archive page" danger busy={busy === 'archive'} onConfirm={() => void archive()} onClose={() => setConfirm(null)}>
        <p>The page leaves the site and its menu, and the assistant stops using its text.</p>
      </ConfirmSheet>
      <VersionsSheet
        open={versionsOpen}
        pageId={detail.page.id}
        pageName={previewPage.nav_label}
        client={client}
        canRestore={admin}
        onClose={() => setVersionsOpen(false)}
        onRestored={(d) => {
          loadDetail(d);
          setVersionsOpen(false);
          setToast({ text: 'Restored into the draft. Publish to put it live.', undo: false });
        }}
      />
      {toast !== null && (
        <Toast onClose={() => setToast(null)} ms={toast.undo ? 10_000 : 5000}>
          {toast.text}
          {toast.undo && s.undo !== null && (
            <>
              {' '}
              <button
                type="button"
                className="editor-link editor-link--toast"
                onClick={() => {
                  dispatch({ type: 'undo' });
                  setToast(null);
                }}
              >
                Undo
              </button>
            </>
          )}
        </Toast>
      )}
    </section>
  );
}

/**
 * The editor column (plan FD-68, spec §6.9): loads the page, then edits it. A stale answer reloads the page, so the
 * person's own unsaved draft is dropped only by their choice ("Reload"), never by the editor.
 */
export function EditorColumn({ page, host, admin, client, reloadKey = 0, onSummary, onArchived }: {
  page: SitePageSummary;
  host: string | null;
  admin: boolean;
  client: EditorClient;
  /** changes when something outside the page changes how it looks (the site look): the preview loads again */
  reloadKey?: number;
  onSummary(p: SummaryPatch): void;
  onArchived(): void;
}) {
  const [load, setLoad] = useState<{ status: 'loading' } | { status: 'error' } | { status: 'ready'; detail: PageDetail }>({ status: 'loading' });
  const [token, setToken] = useState(0);

  useEffect(() => {
    let live = true;
    setLoad({ status: 'loading' });
    client.detail(page.id).then(
      (detail) => live && setLoad({ status: 'ready', detail }),
      (err: unknown) => {
        console.warn('website page load failed', failureCode(err));
        if (live) setLoad({ status: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [client, page.id, token]);

  if (load.status === 'loading') return <section className="website-editor website-editor--wait"><Spinner /></section>;
  if (load.status === 'error') {
    return (
      <section className="website-editor">
        <Notice tone="error">The page could not load.</Notice>
        <Button variant="secondary" small onClick={() => setToken((n) => n + 1)}>
          Try again
        </Button>
      </section>
    );
  }
  return <Editing key={`${page.id}:${token}`} detail={load.detail} host={host} admin={admin} client={client} reloadKey={reloadKey} onSummary={onSummary} onReload={() => setToken((n) => n + 1)} onArchived={onArchived} />;
}
