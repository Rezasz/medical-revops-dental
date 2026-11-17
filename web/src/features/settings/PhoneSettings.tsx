import { Download, Monitor } from 'lucide-react';
import { useSyncExternalStore, type ReactNode } from 'react';
import { PRACTICE_NAME } from '../../app/brand';
import { sessionView, useSession } from '../../app/session';
import { useTheme } from '../../app/theme';
import { installState, promptInstall, subscribeInstall } from '../../lib/install';
import { Avatar, Button, SectionLabel, SettingRow, Toggle } from '../../ui';
import { DemoDataCard } from './DemoDataCard';
import { DemoNumbersCard } from './DemoNumbersCard';
import { NotificationsRow } from './Notifications';

function ToggleRow({ title, sub, checked, onChange }: { title: string; sub: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="pset-row">
      <div className="pset-row__text">
        <strong>{title}</strong>
        <span className="muted small">{sub}</span>
      </div>
      <Toggle checked={checked} onChange={onChange} label={<span className="sr-only">{title}</span>} />
    </div>
  );
}

/** What the install row shows, by state; `unsupported` draws no row at all. */
function InstallRow(): ReactNode {
  const state = useSyncExternalStore(subscribeInstall, installState, () => 'unsupported' as const);
  if (state === 'unsupported') return null;
  return (
    <SettingRow
      icon={Download}
      tone="teal"
      title="Install the app"
      sub={state === 'ios' ? 'Share → Add to Home Screen' : state === 'available' ? 'Open RevOps from your home screen' : undefined}
      right={
        state === 'available' ? (
          <Button small onClick={() => void promptInstall().catch(() => {})}>
            Install
          </Button>
        ) : state === 'installed' ? (
          <span className="muted small">Installed</span>
        ) : undefined
      }
    />
  );
}

/** Settings below 768 px (the same route): who you are, the device's own switches, and Sign out. Practice settings stay on the desktop. */
export function PhoneSettings() {
  const { me, signOut } = useSession();
  const { theme, choice, setChoice } = useTheme();
  if (!me) return null;
  const view = sessionView(me);
  return (
    <div className="stack pset">
      <section className="pset-profile">
        <Avatar name={view.name} size={48} />
        <div className="pset-profile__text">
          <strong>{view.name}</strong>
          <span className="muted small">
            <span>{view.roleLabel}</span> · <span>{PRACTICE_NAME}</span>
          </span>
        </div>
      </section>
      <SectionLabel>This device</SectionLabel>
      <div className="pset-list">
        <ToggleRow title="Dark mode" sub="Off is the light theme" checked={theme === 'dark'} onChange={(on) => setChoice(on ? 'dark' : 'light')} />
        <ToggleRow title="Match this device" sub="Follow the phone's light or dark setting" checked={choice === 'system'} onChange={(on) => setChoice(on ? 'system' : theme)} />
      </div>
      <NotificationsRow />
      <InstallRow />
      {view.role === 'admin' && <DemoDataCard />}
      {view.role === 'admin' && <DemoNumbersCard />}
      {view.role === 'admin' && <SettingRow icon={Monitor} tone="muted" title="Practice settings live on the desktop" sub="Connections, schedule and the team" />}
      <Button variant="secondary" block onClick={() => void signOut()}>
        Sign out
      </Button>
    </div>
  );
}
