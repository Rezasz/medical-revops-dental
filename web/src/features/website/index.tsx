import { useCallback, useState } from 'react';
import { serverNowMs } from '../../lib/clock';
import { usePolling } from '../../lib/usePolling';
import { Notice, Segmented, Spinner } from '../../ui';
import { DemoDataNote } from '../demo/DemoDataNote';
import { useDemoNotice } from '../demo/useDemoNotice';
import { failureCode, websiteClient, type WebsiteClient } from './api';
import { siteHost, sortTabs, websiteNoticeRange } from './model';
import { WEBSITE_TABS } from './tabs';
import { Tiles } from './Tiles';
import './website.css';

const REFRESH_MS = 60_000;

/** Reads through `load`, and on a refusal leaves the code, and only the code, in the console. */
function logged<T>(what: string, load: () => Promise<T>): () => Promise<T> {
  return () =>
    load().catch((err: unknown) => {
      console.warn(`website ${what} failed`, failureCode(err));
      throw err;
    });
}

/**
 * The Website page (plan FD-67, spec §6.9): the header with the live site's link, the site's four 30-day tiles, and the
 * tabs over `WEBSITE_TABS` (FD-67's "Pages & editor"; FD-69 adds "Booking & forms").
 */
export function WebsitePage({ client = websiteClient }: { client?: WebsiteClient }) {
  const tabs = sortTabs(WEBSITE_TABS);
  const [tabId, setTabId] = useState(tabs[0]?.id ?? '');
  const tab = tabs.find((t) => t.id === tabId) ?? tabs[0];

  const { data: site, error: pagesError } = usePolling(useCallback(logged('pages', () => client.pages()), [client]), [], REFRESH_MS);
  const { data: stats, error: statsError } = usePolling(useCallback(logged('stats', () => client.stats()), [client]), [], REFRESH_MS);
  const host = site === null ? null : siteHost(site.site_url);
  const [opened] = useState(() => serverNowMs());
  const notice = useDemoNotice(websiteNoticeRange(opened));

  return (
    <div className="website">
      <header className="website-head">
        <div className="website-head__text">
          <p className="website-eyebrow">Website{host !== null && ` · ${host}`}</p>
          <h1 className="website-title">
            Your <span className="website-title__grad">website</span>
          </h1>
          <p className="website-sub">Pages, online booking and lead forms. Every visitor can chat with the same assistant.</p>
        </div>
        {site !== null && host !== null && (
          <a className="btn btn--ghost website-live" href={site.site_url} target="_blank" rel="noopener noreferrer">
            View live site <span aria-hidden>↗</span>
          </a>
        )}
      </header>

      <DemoDataNote notice={notice} />

      {stats !== null ? <Tiles stats={stats} /> : statsError && <Notice tone="warn">The site's numbers could not load.</Notice>}

      {tab !== undefined && (
        <div className="website-tabs">
          <Segmented label="Website sections" value={tab.id} onChange={setTabId} options={tabs.map((t) => ({ value: t.id, label: t.label }))} />
        </div>
      )}

      {site === null ? (
        pagesError ? <Notice tone="error">The website's pages could not load.</Notice> : <Spinner />
      ) : (
        tab !== undefined && <tab.Panel site={site} />
      )}
    </div>
  );
}
