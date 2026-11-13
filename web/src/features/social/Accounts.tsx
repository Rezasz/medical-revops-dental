import type { SocialAccountView } from '@contracts';
import { useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { serverNowMs } from '../../lib/clock';
import { usePolling } from '../../lib/usePolling';
import { Empty, Notice, Sheet, Spinner } from '../../ui';
import { DialogFooter, DialogLayout } from '../workflows/SwitchDialog';
import { socialClient, type SocialClient } from './api';
import { AccountCard } from './AccountCard';
import { accountControls, bannerLine, NO_SOCIAL_CONNECTOR, socialErrorText } from './model';
import './social.css';

const REFRESH_MS = 60_000;

type Busy = { id: string; what: 'connect' | 'disconnect' | 'auto_publish' | 'route_inbox' } | null;

/**
 * The Connected accounts tab (plan FD-77, spec §6.9): a brand-gradient banner with the count, then the nine networks in
 * a grid, 3 across, 2 at tablet width and 1 on phones. Connecting, disconnecting and the toggles are an admin's; each
 * answer replaces what it changed, and a refusal is one fixed sentence. With no `social` connector the tab is an Empty.
 */
export function Accounts({ client = socialClient }: { client?: SocialClient }) {
  const { me } = useSession();
  const role = me === null ? 'staff' : navRoleOf(me.user);
  const { data, error, set } = usePolling(() => client.accounts(), [client], REFRESH_MS);
  const [busy, setBusy] = useState<Busy>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<SocialAccountView | null>(null);

  const run = async (b: NonNullable<Busy>, call: () => Promise<void>): Promise<void> => {
    setBusy(b);
    setFailure(null);
    try {
      await call();
    } catch (err) {
      console.warn('social account change failed', b.what, err instanceof Error ? err.name : 'error');
      setFailure(socialErrorText(err));
    } finally {
      setBusy(null);
      setLeaving(null);
    }
  };
  const replaceAll = (accounts: SocialAccountView[]) => set((cur) => (cur === null ? cur : { ...cur, accounts }));
  const replaceOne = (account: SocialAccountView) => set((cur) => (cur === null ? cur : { ...cur, accounts: cur.accounts.map((a) => (a.id === account.id ? account : a)) }));

  if (data === null) return error ? <Notice tone="error">Connected accounts could not load.</Notice> : <Spinner />;
  if (!data.connector) return <Empty>{NO_SOCIAL_CONNECTOR}</Empty>;
  const nowMs = serverNowMs();

  return (
    <div className="so-tab">
      <p className="so-banner">{bannerLine(data.accounts)}</p>
      {failure && <Notice tone="error">{failure}</Notice>}
      {error && <Notice tone="warn">Connected accounts could not refresh. Showing the last answer.</Notice>}
      <ul className="so-grid" aria-label="Connected accounts">
        {data.accounts.map((a) => (
          <AccountCard
            key={a.id}
            account={a}
            controls={accountControls(a, role, nowMs)}
            busy={busy?.id === a.id ? busy.what : null}
            onConnect={() => void run({ id: a.id, what: 'connect' }, async () => replaceAll(await client.connect(a.id)))}
            onDisconnect={() => setLeaving(a)}
            onSetting={(key, on) => void run({ id: a.id, what: key }, async () => replaceOne(await client.settings(a.id, { [key]: on })))}
          />
        ))}
      </ul>
      {leaving && (
        <Sheet open title={`Disconnect ${leaving.network_label}?`} onClose={() => setLeaving(null)}>
          <DialogLayout
            footer={
              <DialogFooter
                onCancel={() => setLeaving(null)}
                confirm={{ label: 'Disconnect', variant: 'danger', busy: busy?.id === leaving.id, onClick: () => void run({ id: leaving.id, what: 'disconnect' }, async () => replaceAll(await client.disconnect(leaving.id))) }}
              />
            }
          >
            <p>
              Comments and DMs from {leaving.network_label} stop coming into the Inbox, and approved content stops going out to it. Both
              toggles turn off. Nothing is deleted on {leaving.network_label}.
            </p>
          </DialogLayout>
        </Sheet>
      )}
    </div>
  );
}
