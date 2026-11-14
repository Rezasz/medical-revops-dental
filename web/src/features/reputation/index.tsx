import { navRoleOf } from '../../app/nav';
import { navigate } from '../../app/router';
import { useSession } from '../../app/session';
import { serverNowMs } from '../../lib/clock';
import { useState } from 'react';
import { Segmented } from '../../ui';
import { DemoDataNote } from '../demo/DemoDataNote';
import { useDemoNotice } from '../demo/useDemoNotice';
import { reputationNoticeRange, sortTabs } from './model';
import { REPUTATION_TABS } from './tabs';
import './reputation.css';

/**
 * The Reputation page (plan FD-70, spec §6.9): the header, then the tab the URL names (`/reputation/:tab`, the first
 * tab at `/reputation`), from REPUTATION_TABS sorted by `order` for the viewer's role. An unknown tab shows the first.
 */
export function ReputationPage({ tab }: { tab?: string }) {
  const { me } = useSession();
  const tabs = sortTabs(REPUTATION_TABS, me === null ? 'staff' : navRoleOf(me.user));
  const active = tabs.find((t) => t.key === tab) ?? tabs[0];
  const first = tabs[0]?.key;
  const Tab = active?.element;
  const [opened] = useState(() => serverNowMs());
  const notice = useDemoNotice(reputationNoticeRange(opened));

  return (
    <div className="repu-page">
      <header className="repu-head">
        <div className="repu-head__text">
          <p className="repu-eyebrow">Reputation</p>
          <h1 className="repu-title">
            What patients are <span className="repu-title__grad">saying.</span>
          </h1>
          <p className="repu-sub">Every review from every platform in one feed, with AI-drafted replies that never confirm someone is a patient.</p>
        </div>
        {tabs.length > 1 && active && (
          <Segmented
            label="Reputation"
            value={active.key}
            onChange={(k) => navigate(k === first ? '/reputation' : `/reputation/${k}`)}
            options={tabs.map((t) => ({ value: t.key, label: t.label }))}
          />
        )}
      </header>
      <DemoDataNote notice={notice} />
      {Tab && <Tab />}
    </div>
  );
}
