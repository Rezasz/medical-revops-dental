import { useState } from 'react';
import { practiceToday } from '../../lib/format';
import { Segmented } from '../../ui';
import { reportsClient, type ReportsClient } from './api';
import { LiveDot } from './LivePanel';
import { DEFAULT_RANGE, sortTabs, type RangeSel } from './model';
import { RangePicker } from './RangePicker';
import { REPORT_TABS } from './tabs';
import './reports.css';

/**
 * The Reports page (plan FD-79, spec §6.11): the header with the range picker, and the tab over `REPORT_TABS` (FD-79's
 * "Live operations"; FD-80 adds "KPIs"). The range belongs to the page, so a tab opens on the range the viewer picked.
 */
export function ReportsPage({ client = reportsClient }: { client?: ReportsClient }) {
  const tabs = sortTabs(REPORT_TABS);
  const [tabId, setTabId] = useState(tabs[0]?.id ?? '');
  const [range, setRange] = useState<RangeSel>(DEFAULT_RANGE);
  const tab = tabs.find((t) => t.id === tabId) ?? tabs[0];

  return (
    <div className="reports">
      <header className="rpt-head">
        <div className="rpt-head__text">
          <p className="rpt-eyebrow">
            <LiveDot />
            Reports · Live
          </p>
          <h1 className="rpt-title">
            See what's happening, <span className="rpt-title__accent">live</span>.
          </h1>
        </div>
        <RangePicker value={range} onChange={setRange} today={practiceToday()} />
      </header>

      {tabs.length > 1 && tab !== undefined && (
        <div className="rpt-tabs">
          <Segmented label="Report sections" value={tab.id} onChange={setTabId} options={tabs.map((t) => ({ value: t.id, label: t.label }))} />
        </div>
      )}

      {tab !== undefined && <tab.Panel client={client} range={range} />}
    </div>
  );
}
