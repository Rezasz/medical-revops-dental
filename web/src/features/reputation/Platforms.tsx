import type { PlatformView } from '@contracts';
import { useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { serverNowMs } from '../../lib/clock';
import { usePolling } from '../../lib/usePolling';
import { Empty, Notice, Sheet, Spinner } from '../../ui';
import { DialogFooter, DialogLayout } from '../workflows/SwitchDialog';
import { requestsClient, type RequestsClient } from './api';
import { NO_CONNECTOR_COPY, requestsErrorText } from './model';
import { PlatformCard } from './PlatformCard';

const REFRESH_MS = 60_000;

/**
 * The Platforms tab (plan FD-71): the nine review platforms in a grid, 3 across, 2 at tablet width and 1 on phones.
 * Connecting or disconnecting is an admin's; each answer replaces the grid, and a refusal is one fixed sentence. With no
 * `reviews` connector the tab is FD-70's Empty.
 */
export function Platforms({ client = requestsClient }: { client?: RequestsClient }) {
  const { me } = useSession();
  const admin = me !== null && navRoleOf(me.user) === 'admin';
  const { data, error, set } = usePolling(() => client.platforms(), [client], REFRESH_MS);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<PlatformView | null>(null);

  const change = async (key: PlatformView['key'], on: boolean): Promise<void> => {
    setBusy(key);
    setFailure(null);
    try {
      const platforms = await (on ? client.connect(key) : client.disconnect(key));
      set((cur) => (cur === null ? cur : { ...cur, platforms }));
      setLeaving(null);
    } catch (err) {
      setFailure(requestsErrorText(err));
      setLeaving(null);
    } finally {
      setBusy(null);
    }
  };

  if (data === null) return error ? <Notice tone="error">Platforms could not load.</Notice> : <Spinner />;
  if (!data.connector) return <Empty>{NO_CONNECTOR_COPY}</Empty>;
  const nowMs = serverNowMs();

  return (
    <div className="rep">
      {failure && <Notice tone="error">{failure}</Notice>}
      {error && <Notice tone="warn">Platforms could not refresh. Showing the last answer.</Notice>}
      <ul className="repu-pgrid" aria-label="Review platforms">
        {data.platforms.map((p) => (
          <PlatformCard key={p.key} platform={p} nowMs={nowMs} admin={admin} busy={busy === p.key} onConnect={() => void change(p.key, true)} onDisconnect={() => setLeaving(p)} />
        ))}
      </ul>
      {leaving && (
        <Sheet open title={`Disconnect ${leaving.name}?`} onClose={() => setLeaving(null)}>
          <DialogLayout footer={<DialogFooter onCancel={() => setLeaving(null)} confirm={{ label: 'Disconnect', variant: 'danger', busy: busy === leaving.key, onClick: () => void change(leaving.key, false) }} />}>
            <p>{leaving.name}&rsquo;s reviews stop syncing here, and the platform leaves the review-request link. Nothing is deleted on {leaving.name}.</p>
          </DialogLayout>
        </Sheet>
      )}
    </div>
  );
}
