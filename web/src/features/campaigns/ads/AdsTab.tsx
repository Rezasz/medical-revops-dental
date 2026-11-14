import { Plus, Zap } from 'lucide-react';
import { useState } from 'react';
import { navRoleOf } from '../../../app/nav';
import { useSession } from '../../../app/session';
import { serverNowMs } from '../../../lib/clock';
import { useMediaQuery } from '../../../lib/useMediaQuery';
import { Button, Chip, Empty, Notice, Spinner, Tag } from '../../../ui';
import { DemoDataNote } from '../../demo/DemoDataNote';
import { useDemoNotice } from '../../demo/useDemoNotice';
import { CAMPAIGNS_WIDE_QUERY } from '../../visibility/model';
import { adsStore, useAds, type AdsStore } from './api';
import { AD_PLATFORM_LABELS, ADS_FOOTNOTE, adsNoticeRange, campaignSub, money, NOT_CONNECTED_COPY, platformChips, SPEED_NOTE, speedLine } from './ads';
import { AdsCompact, StatusSwitch } from './AdsCompact';
import { CreateCampaignDialog } from './CreateCampaignDialog';
import './ads.css';

const useAdmin = (): boolean => {
  const { me } = useSession();
  return me !== null && navRoleOf(me.user) === 'admin';
};

/**
 * The Paid ads tab (plan FD-73, spec §6.9): four tiles, the platform chips, the speed-to-lead note, the campaigns with
 * their spend, leads and booked patients (our own counts), and the footnote. Admins switch a campaign; staff see a chip.
 */
export function AdsTab({ store = adsStore }: { store?: AdsStore }) {
  const admin = useAdmin();
  const wide = useMediaQuery(CAMPAIGNS_WIDE_QUERY);
  const { view, failed, platform } = useAds(store);
  const [rowError, setRowError] = useState<string | null>(null);
  // In the tab, not in AdsCompact: the phone's compact card has no note
  const [opened] = useState(() => serverNowMs());
  const notice = useDemoNotice(adsNoticeRange(opened));

  if (view === null) return failed ? <Notice tone="error">Paid ads could not load.</Notice> : <Spinner />;
  if (!view.connected) return <Empty>{NOT_CONNECTED_COPY}</Empty>;

  return (
    <div className="ads">
      {view.error !== null && <Notice tone="warn">{`The ad platform did not answer (${view.error}). Spend shows $0 until it does; leads and booked patients are our own.`}</Notice>}
      {failed && <Notice tone="warn">Paid ads could not refresh. Showing the last answer.</Notice>}
      <DemoDataNote notice={notice} />
      <div className="ads-tiles">
        <div className="ads-tile ads-tile--featured">
          <span className="ads-tile__label">Cost per booked patient</span>
          <span className="ads-tile__value">{money(view.tiles.cost_per_booked_cents)}</span>
        </div>
        <div className="ads-tile">
          <span className="ads-tile__label">Spend this month</span>
          <span className="ads-tile__value">{money(view.tiles.spend_cents)}</span>
        </div>
        <div className="ads-tile">
          <span className="ads-tile__label">Leads</span>
          <span className="ads-tile__value">{view.tiles.leads}</span>
        </div>
        <div className="ads-tile">
          <span className="ads-tile__label">Booked patients</span>
          <span className="ads-tile__value ads-tile__value--accent">{view.tiles.booked}</span>
        </div>
      </div>
      <div className="ads-chips" role="group" aria-label="Platforms">
        {platformChips(view).map((c) => (
          <Chip key={c.key} selected={(platform ?? 'all') === c.key} onClick={() => store.setPlatform(c.key === 'all' ? null : c.key)}>
            {c.label} <span className="ads-chips__count">{c.count}</span>
          </Chip>
        ))}
      </div>
      <div className="ads-speed">
        <Zap size={18} aria-hidden />
        <p>
          <strong>{SPEED_NOTE}</strong>
          <span>{speedLine(view.speed)}</span>
        </p>
      </div>
      {rowError && <Notice tone="error">{rowError}</Notice>}
      {wide ? (
        view.campaigns.length === 0 ? (
          <p className="muted">No campaigns on this platform yet.</p>
        ) : (
          <table className="ads-table">
            <thead>
              <tr>
                <th scope="col">Campaign</th>
                <th scope="col">Spend</th>
                <th scope="col">Leads</th>
                <th scope="col">Booked</th>
                <th scope="col">Per patient</th>
                <th scope="col">
                  <span className="sr-only">Status</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {view.campaigns.map((c) => (
                <tr key={c.id}>
                  <td>
                    <div className="ads-camp">
                      <Tag tone="navy" outline>
                        {AD_PLATFORM_LABELS[c.platform]}
                      </Tag>
                      <span className="ads-camp__sub">{campaignSub(c)}</span>
                      <strong className="ads-camp__name">{c.name}</strong>
                    </div>
                  </td>
                  <td>{money(c.spend_cents)}</td>
                  <td>{c.leads}</td>
                  <td className="ads-table__booked">{c.booked}</td>
                  <td>{money(c.cost_per_booked_cents)}</td>
                  <td className="ads-table__switch">
                    <StatusSwitch row={c} admin={admin} store={store} onError={setRowError} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : (
        <AdsCompact rows={view.campaigns} admin={admin} store={store} onError={setRowError} />
      )}
      <p className="ads-foot small muted">{ADS_FOOTNOTE}</p>
    </div>
  );
}

/** The header's button, for admins: Create campaign, while an ads account is connected. */
export function AdsActions({ store = adsStore }: { store?: AdsStore }) {
  const admin = useAdmin();
  const { view } = useAds(store);
  const [open, setOpen] = useState(false);
  if (!admin) return null;
  return (
    <>
      <Button disabled={view === null || !view.connected} onClick={() => setOpen(true)}>
        <Plus size={16} aria-hidden />
        Create campaign
      </Button>
      <CreateCampaignDialog open={open} onClose={() => setOpen(false)} store={store} />
    </>
  );
}
