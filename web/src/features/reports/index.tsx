import { useState } from 'react';
import { sessionView, useSession } from '../../app/session';
import { practiceToday } from '../../lib/format';
import { Segmented } from '../../ui';
import { reportsClient, type ReportsClient } from './api';
import { LiveDot } from './LivePanel';
import { DEFAULT_RANGE, rangeForTab, sortTabs, type RangeSel } from './model';
import { RangePicker } from './RangePicker';
import { REPORT_TABS } from './tabs';
import './reports.css';

/**
 * The Reports page (plan FD-79, spec §6.11): the header with the range picker, and the tab over `REPORT_TABS` (FD-79's
 * "Live operations"; FD-80's "KPIs", for admins). The range belongs to the page, so a tab opens on the range the viewer
 * picked, unless it offers only some presets: then it draws `rangeForTab` and the page's range is left alone.
 */
export function ReportsPage({ client = reportsClient }: { client?: ReportsClient }) {
  const { me } = useSession();
  const role = me === null ? 'staff' : sessionView(me).role;
  const tabs = sortTabs(REPORT_TABS.filter((t) => t.roles === undefined || t.roles.includes(role)));
  const [tabId, setTabId] = useState(tabs[0]?.id ?? '');
  const [range, setRange] = useState<RangeSel>(DEFAULT_RANGE);
  const tab = tabs.find((t) => t.id === tabId) ?? tabs[0];
  const shown = rangeForTab(range, tab?.presets);

  return (
    <div className="reports">
      <header className="rpt-head">
        {tab?.Head !== undefined ? (
          <tab.Head />
        ) : (
          <div className="rpt-head__text">
            <p className="rpt-eyebrow">
              <LiveDot />
              Reports · Live
            </p>
            <h1 className="rpt-title">
              See what's happening, <span className="rpt-title__accent">live</span>.
            </h1>
          </div>
        )}
        <RangePicker value={shown} onChange={setRange} today={practiceToday()} presets={tab?.presets} />
      </header>

      {tabs.length > 1 && tab !== undefined && (
        <div className="rpt-tabs">
          <Segmented label="Report sections" value={tab.id} onChange={setTabId} options={tabs.map((t) => ({ value: t.id, label: t.label }))} />
        </div>
      )}

      {tab !== undefined && <tab.Panel client={client} range={shown} />}
    </div>
  );
}
