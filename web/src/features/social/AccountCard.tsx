import type { SocialAccountView } from '@contracts';
import { Inbox, Send } from 'lucide-react';
import { Button, SettingRow, Toggle } from '../../ui';
import { AUTO_PUBLISH, ROUTE_INBOX, networkLetter, type AccountControls } from './model';

type Setting = 'auto_publish' | 'route_inbox';

/**
 * One account on the Connected accounts tab (plan FD-77): the network's letter chip and colour, name and handle; a
 * connected account's followers, last sync and two toggles (an admin's to change, read-only for staff) with
 * **Disconnect**; any other account **Connect** (admins). `busy` names this account's change in flight.
 */
export function AccountCard({ account, controls, busy, onConnect, onDisconnect, onSetting }: {
  account: SocialAccountView;
  controls: AccountControls;
  busy: Setting | 'connect' | 'disconnect' | null;
  onConnect: () => void;
  onDisconnect: () => void;
  onSetting: (key: Setting, on: boolean) => void;
}) {
  const readOnly = controls.toggles !== 'edit';
  const toggle = (key: Setting, label: string) => (
    <Toggle checked={account[key]} disabled={readOnly || busy !== null} onChange={(on) => onSetting(key, on)} label={<span className="sr-only">{label}</span>} />
  );
  return (
    <li className={`so-card${controls.connected ? '' : ' so-card--off'}`} aria-label={`${account.network_label}: ${account.name}`}>
      <div className="so-card__head">
        <span className={`so-net so-net--${account.network}`} aria-hidden>
          {networkLetter(account)}
        </span>
        <div className="so-card__who">
          <h3 className="so-card__name">{account.network_label}</h3>
          <p className="so-card__handle small muted" dir="auto">
            {account.name} · {account.handle}
          </p>
        </div>
      </div>
      {controls.connected ? (
        <>
          <p className="so-card__stats">
            <strong>{controls.followers}</strong> followers <span className="muted small">· {controls.synced}</span>
          </p>
          <div className="so-card__settings">
            <SettingRow icon={Send} tone="teal" title={AUTO_PUBLISH.title} sub={AUTO_PUBLISH.sub} right={toggle('auto_publish', AUTO_PUBLISH.title)} />
            <SettingRow icon={Inbox} title={ROUTE_INBOX.title} right={toggle('route_inbox', ROUTE_INBOX.title)} />
          </div>
          {controls.action === 'disconnect' && (
            <div className="so-card__actions">
              <Button variant="secondary" small busy={busy === 'disconnect'} disabled={busy !== null} onClick={onDisconnect}>
                Disconnect
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="so-card__stats muted">{controls.status}</p>
          {controls.action === 'connect' && (
            <div className="so-card__actions">
              <Button small busy={busy === 'connect'} disabled={busy !== null} onClick={onConnect}>
                Connect
              </Button>
            </div>
          )}
        </>
      )}
    </li>
  );
}
