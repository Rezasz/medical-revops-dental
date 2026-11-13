import type { AdCampaignRow } from '@contracts';
import { useState } from 'react';
import { Spinner, Tag, Toggle } from '../../../ui';
import { adsStore, useAds, type AdsStore } from './api';
import { adsErrorText, adsFailureCode, compactHead, compactLine, money, NOT_CONNECTED_COPY, speedLine } from './ads';
import './ads.css';

/**
 * A campaign's on/off. An admin gets the switch, which asks the platform and then reloads the overview; staff see a chip.
 * A refusal goes to `onError` as a fixed sentence.
 */
export function StatusSwitch({ row, admin, store, onError }: { row: AdCampaignRow; admin: boolean; store: AdsStore; onError: (text: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const on = row.status === 'on';
  if (!admin) {
    return <Tag tone={on ? 'green' : 'muted'}>{on ? 'On' : 'Off'}</Tag>;
  }
  const flip = async (next: boolean): Promise<void> => {
    setBusy(true);
    onError(null);
    try {
      await store.client.status(row.id, next ? 'on' : 'off');
      await store.reload();
    } catch (err) {
      console.warn('ads status failed', adsFailureCode(err));
      onError(adsErrorText(err));
    } finally {
      setBusy(false);
    }
  };
  return <Toggle checked={on} disabled={busy} onChange={(v) => void flip(v)} label={<span className="sr-only">{`${on ? 'Pause' : 'Run'} ${row.name}`}</span>} />;
}

/** Below 768px, the table's rows: "Google Ads · Search", the name, "$1,912 · 27 booked", and the switch or chip. */
export function AdsCompact({ rows, admin, store = adsStore, onError }: { rows: readonly AdCampaignRow[]; admin: boolean; store?: AdsStore; onError: (text: string | null) => void }) {
  if (rows.length === 0) return <p className="muted">No campaigns on this platform yet.</p>;
  return (
    <ul className="ads-rows" aria-label="Campaigns">
      {rows.map((c) => (
        <li key={c.id} className="ads-row">
          <div className="ads-row__text">
            <span className="ads-row__head">{compactHead(c)}</span>
            <strong className="ads-row__name">{c.name}</strong>
            <span className="ads-row__line">{compactLine(c)}</span>
          </div>
          <StatusSwitch row={c} admin={admin} store={store} onError={onError} />
        </li>
      ))}
    </ul>
  );
}

/** The Campaigns page's phone card: the cost per booked patient, the booked patients and the speed line. */
export function AdsCompactCard({ store = adsStore }: { store?: AdsStore }) {
  const { view } = useAds(store);
  if (view === null) return <Spinner />;
  if (!view.connected) return <p className="muted">{NOT_CONNECTED_COPY}</p>;
  return (
    <div className="ads-card">
      <dl className="ads-card__figures">
        <div>
          <dt>Per booked patient</dt>
          <dd>{money(view.tiles.cost_per_booked_cents)}</dd>
        </div>
        <div>
          <dt>Booked patients</dt>
          <dd>{view.tiles.booked}</dd>
        </div>
      </dl>
      <p className="small muted">{speedLine(view.speed)}</p>
    </div>
  );
}
