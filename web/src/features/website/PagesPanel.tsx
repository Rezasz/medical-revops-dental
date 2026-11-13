import type { SitePageSummary } from '@contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { INBOX_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Empty, Notice, Sheet } from '../../ui';
import type { SitePages } from './api';
import { editorClient, failureCode } from './editor/api';
import { EditorColumn, type SummaryPatch } from './editor/EditorColumn';
import { NewPageDialog } from './editor/NewPageDialog';
import { ThemeDialog } from './editor/ThemeDialog';
import { pageLine, siteHost, statusWord } from './model';
import { Preview } from './Preview';

/** A page's name, path, status dot and 30-day line. */
function RowText({ page }: { page: SitePageSummary }) {
  const status = statusWord(page.state);
  return (
    <>
      <span className="website-row__top">
        <span className="website-row__name">{page.nav_label}</span>
        <span className={`website-status website-status--${status.tone}`}>
          <i aria-hidden />
          {status.text}
        </span>
      </span>
      <span className="website-row__path">{page.path}</span>
      <span className="website-row__line">{pageLine(page)}</span>
    </>
  );
}

const same = (a: SummaryPatch | undefined, b: SummaryPatch): boolean =>
  a !== undefined && a.state === b.state && a.nav_label === b.nav_label && a.in_nav === b.in_nav && a.published_at === b.published_at && a.published_by === b.published_by;

/**
 * The "Pages & editor" tab (plan FD-67, FD-68): the pages list and, from 768 px, the selected page's editor with its
 * preview beside the fields. Below 768 px there is no editor: the list is full width, each page's preview opens from its
 * own "Preview" button in a sheet, and a line says to edit on a computer.
 */
export function PagesPanel({ site }: { site: SitePages }) {
  const wide = useMediaQuery(INBOX_SPLIT_QUERY);
  const { me } = useSession();
  const admin = me !== null && navRoleOf(me.user) === 'admin';
  const host = siteHost(site.site_url);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The list after this person made or archived a page; the page's own polled copy replaces it when it arrives.
  const [fresh, setFresh] = useState<SitePages | null>(null);
  const [patches, setPatches] = useState<Record<number, SummaryPatch>>({});
  const [newOpen, setNewOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const [theme, setTheme] = useState<SitePages['theme'] | null>(null);
  const [lookRev, setLookRev] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setFresh(null);
  }, [site]);
  const current = fresh ?? site;
  const pages = useMemo(() => current.pages.map((p) => (patches[p.id] ? { ...p, ...patches[p.id] } : p)), [current.pages, patches]);
  const selected = pages.find((p) => p.id === selectedId) ?? pages.find((p) => p.key === 'home') ?? pages[0] ?? null;

  const onSummary = useCallback((p: SummaryPatch) => setPatches((prev) => (same(prev[p.id], p) ? prev : { ...prev, [p.id]: p })), []);
  const refresh = useCallback(async () => {
    try {
      setFresh(await editorClient.pages());
    } catch (err) {
      console.warn('website pages reload failed', failureCode(err));
      setNotice('The pages list could not reload.');
    }
  }, []);

  if (selected === null) return <Empty>No pages yet.</Empty>;

  return (
    <div className={`website-pages ${wide ? 'website-pages--edit' : ''}`}>
      {!wide && <Notice>Edit the website on a computer.</Notice>}
      <section className="website-list" aria-label="Pages">
        <div className="website-list__head">
          <h2 className="website-list__title">Pages</h2>
          {wide && (
            <span className="website-list__actions">
              <Button variant="secondary" small disabled={!admin || pages.length >= 20} title={pages.length >= 20 ? 'A site holds at most 20 pages' : undefined} onClick={() => setNewOpen(true)}>
                + New page
              </Button>
              <Button variant="secondary" small onClick={() => setThemeOpen(true)}>
                Site look
              </Button>
            </span>
          )}
        </div>
        <ul className="website-list__rows">
          {pages.map((p) =>
            wide ? (
              <li key={p.id}>
                <button type="button" className={`website-row ${p.id === selected.id ? 'website-row--on' : ''}`} aria-pressed={p.id === selected.id} onClick={() => setSelectedId(p.id)}>
                  <RowText page={p} />
                </button>
              </li>
            ) : (
              <li key={p.id} className="website-row website-row--phone">
                <span className="website-row__body">
                  <RowText page={p} />
                </span>
                <Button
                  variant="secondary"
                  small
                  aria-label={`Preview ${p.nav_label}`}
                  onClick={() => {
                    setSelectedId(p.id);
                    setSheetOpen(true);
                  }}
                >
                  Preview
                </Button>
              </li>
            ),
          )}
        </ul>
      </section>
      {wide ? (
        <div className="website-editor-col">
          {notice !== null && <Notice tone="warn">{notice}</Notice>}
          <EditorColumn
            page={selected}
            host={host}
            admin={admin}
            client={editorClient}
            reloadKey={lookRev}
            onSummary={onSummary}
            onArchived={() => {
              setSelectedId(null);
              void refresh();
            }}
          />
        </div>
      ) : (
        <Sheet open={sheetOpen} title={selected.nav_label} onClose={() => setSheetOpen(false)}>
          <Preview page={selected} host={host} initialMode="mobile" />
        </Sheet>
      )}
      {newOpen && (
        <NewPageDialog
          open
          pages={pages}
          client={editorClient}
          onClose={() => setNewOpen(false)}
          onCreated={(detail) => {
            setNewOpen(false);
            setSelectedId(detail.page.id);
            void refresh();
          }}
        />
      )}
      {themeOpen && (
        <ThemeDialog
          open
          theme={theme ?? current.theme}
          client={editorClient}
          readOnly={!admin}
          onClose={() => setThemeOpen(false)}
          onSaved={(saved) => {
            setTheme(saved);
            setThemeOpen(false);
            setLookRev((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
