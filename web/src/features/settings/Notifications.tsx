import { Bell, BellOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { readPushState, turnOffPush, turnOnPush, type PushState } from '../../lib/push';
import { Button, Notice, SettingRow, useAction } from '../../ui';

const SUB: Record<PushState, string> = {
  on: 'On: this device gets your reports and alerts',
  off: 'Off',
  blocked: 'Blocked in this browser’s settings. Allow notifications for this site, then come back.',
  'needs-install': 'On iPhone: tap Share, then “Add to Home Screen”, and open Medical RevOps from there.',
  unsupported: 'This browser cannot show notifications.',
};

/** Notifications for this device and whoever is signed in on it. */
export function NotificationsRow() {
  const [state, setState] = useState<PushState | null>(null);
  const [tested, setTested] = useState<string | null>(null);

  useEffect(() => {
    readPushState().then(setState, () => setState('unsupported'));
  }, []);

  const toggle = useAction(async () => {
    setTested(null);
    setState(state === 'on' ? await turnOffPush() : await turnOnPush());
  });
  const test = useAction(async () => {
    setTested(null);
    const res = await api('POST /api/push/test');
    setTested(res.sent > 0 ? 'Sent. It should appear in a few seconds.' : 'No device took it. Turn notifications off and on again.');
  });

  if (!state) return null;
  const canToggle = state === 'on' || state === 'off';
  return (
    <SettingRow
      icon={state === 'on' ? Bell : BellOff}
      tone={state === 'on' ? 'green' : 'muted'}
      title="Notifications on this device"
      sub={SUB[state]}
      right={
        canToggle && (
          <Button small variant={state === 'on' ? 'secondary' : 'gold'} busy={toggle.busy} onClick={() => void toggle.run()}>
            {state === 'on' ? 'Turn off' : 'Turn on'}
          </Button>
        )
      }
    >
      {(state === 'on' || toggle.error) && (
        <div className="stack">
          {toggle.error && <Notice tone="error">{toggle.error}</Notice>}
          {state === 'on' && (
            <Button small variant="secondary" busy={test.busy} onClick={() => void test.run()}>
              Send a test
            </Button>
          )}
          {tested && <Notice tone="ok">{tested}</Notice>}
          {test.error && <Notice tone="error">{test.error}</Notice>}
        </div>
      )}
    </SettingRow>
  );
}
