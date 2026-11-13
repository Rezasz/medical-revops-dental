import { ChevronLeft } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { navRoleOf } from '../../app/nav';
import { Link, navigate } from '../../app/router';
import { useSession } from '../../app/session';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Segmented } from '../../ui';
import { campaignView, CAMPAIGNS_WIDE_QUERY, sortCampaignTabs } from '../visibility/model';
import { CAMPAIGN_TABS } from './tabs';
import './campaigns.css';

/**
 * The Campaigns page (plan FD-74, spec §6.9): the header, then the tab the URL names (`/campaigns/:tab`), from
 * CAMPAIGN_TABS sorted by `order` for the viewer's role. From 768px `/campaigns` and an unknown tab go to the first tab,
 * and the tabs are a bar. Below it `/campaigns` stacks each tab's Compact card, and a tab's path shows its Panel under a
 * back link, with its Actions beneath the title.
 */
export function CampaignsPage({ tab }: { tab?: string }) {
  const { me } = useSession();
  const wide = useMediaQuery(CAMPAIGNS_WIDE_QUERY);
  const role = me === null ? 'staff' : navRoleOf(me.user);
  const shown = campaignView(CAMPAIGN_TABS, role, tab, wide);
  const to = shown.kind === 'redirect' ? shown.to : null;

  useEffect(() => {
    if (to !== null) navigate(to, { replace: true });
  }, [to]);

  if (shown.kind === 'redirect' || shown.kind === 'none') return null;

  if (shown.kind === 'stack') {
    return (
      <div className="camp-page">
        <Header />
        <ul className="camp-stack" aria-label="Campaigns">
          {shown.tabs.map((t) => (
            <li key={t.key} className="camp-card">
              <h2 className="camp-card__title">
                <Link to={`/campaigns/${t.key}`}>{t.label}</Link>
              </h2>
              {t.Compact && <t.Compact />}
              <Link to={`/campaigns/${t.key}`} className="camp-card__open" aria-label={`Open ${t.label}`}>
                Open
              </Link>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const active = shown.tab;
  const Panel = active.Panel;
  const Actions = active.Actions;

  if (!wide) {
    return (
      <div className="camp-page">
        <Link to="/campaigns" className="camp-back">
          <ChevronLeft size={16} aria-hidden />
          Campaigns
        </Link>
        <header className="camp-head camp-head--tab">
          <h1 className="camp-tabtitle">{active.label}</h1>
          {Actions && <Actions />}
        </header>
        <Panel />
      </div>
    );
  }

  return (
    <div className="camp-page">
      <Header actions={Actions ? <Actions /> : null} />
      <Segmented label="Campaigns" value={active.key} onChange={(k) => navigate(`/campaigns/${k}`)} options={sortCampaignTabs(CAMPAIGN_TABS, role).map((t) => ({ value: t.key, label: t.label }))} />
      <Panel />
    </div>
  );
}

function Header({ actions = null }: { actions?: ReactNode }) {
  return (
    <header className="camp-head">
      <div className="camp-head__text">
        <p className="camp-eyebrow">Campaigns</p>
        <h1 className="camp-title">
          Start the <span className="camp-title__grad">conversation.</span>
        </h1>
      </div>
      {actions && <div className="camp-head__actions">{actions}</div>}
    </header>
  );
}
