import type { PlatformView } from '@contracts';
import { ExternalLink } from 'lucide-react';
import { Button } from '../../ui';
import { platformLetter, platformLines } from './model';

/**
 * One platform on the Platforms tab (plan FD-71): the letter chip and name, then a connected platform's rating, count
 * and last sync with **Open public page** and **Disconnect**, or "Not connected" with **Connect**. The buttons are an
 * admin's; `busy` is true while this platform's change is in flight.
 */
export function PlatformCard({ platform, nowMs, admin, busy, onConnect, onDisconnect }: {
  platform: PlatformView;
  nowMs: number;
  admin: boolean;
  busy: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const lines = platformLines(platform, nowMs);
  return (
    <li className={`repu-pcard${lines.connected ? '' : ' repu-pcard--off'}`}>
      <div className="repu-pcard__head">
        <span className={`repu-plat repu-plat--${platform.key}`} aria-hidden>
          {platformLetter(platform.name)}
        </span>
        <h3 className="repu-pcard__name">{platform.name}</h3>
      </div>
      {lines.connected ? (
        <>
          <p className="repu-pcard__stats">{lines.stats}</p>
          <p className="repu-pcard__synced muted small">{lines.synced}</p>
          <div className="repu-pcard__actions">
            {platform.public_url !== null && (
              <a className="btn btn--secondary btn--small" href={platform.public_url} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={14} aria-hidden /> Open public page
              </a>
            )}
            {admin && (
              <Button variant="secondary" small busy={busy} onClick={onDisconnect}>
                Disconnect
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="repu-pcard__stats muted">{lines.status}</p>
          {admin && (
            <div className="repu-pcard__actions">
              <Button small busy={busy} onClick={onConnect}>
                Connect
              </Button>
            </div>
          )}
        </>
      )}
    </li>
  );
}
