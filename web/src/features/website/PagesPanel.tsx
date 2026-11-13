import type { SitePageSummary } from '@contracts';
import { useState } from 'react';
import { INBOX_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Empty, Sheet } from '../../ui';
import type { SitePages } from './api';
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

/**
 * The "Pages & editor" tab (plan FD-67): the pages list and, beside it, the selected page's preview. FD-68 adds the
 * editor column between them. Below 768 px the list is full width and each page's preview opens from its own
 * "Preview" button, in a sheet.
 */
export function PagesPanel({ site }: { site: SitePages }) {
  const wide = useMediaQuery(INBOX_SPLIT_QUERY);
  const host = siteHost(site.site_url);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const selected = site.pages.find((p) => p.id === selectedId) ?? site.pages.find((p) => p.key === 'home') ?? site.pages[0] ?? null;

  if (selected === null) return <Empty>No pages yet.</Empty>;

  return (
    <div className="website-pages">
      <section className="website-list" aria-label="Pages">
        <h2 className="website-list__title">Pages</h2>
        <ul className="website-list__rows">
          {site.pages.map((p) =>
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
        <Preview page={selected} host={host} />
      ) : (
        <Sheet open={sheetOpen} title={selected.nav_label} onClose={() => setSheetOpen(false)}>
          <Preview page={selected} host={host} initialMode="mobile" />
        </Sheet>
      )}
    </div>
  );
}
