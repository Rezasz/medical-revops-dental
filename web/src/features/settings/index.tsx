import type { SettingsResponse } from '@contracts';
import { ChevronRight, Plug, UserX } from 'lucide-react';
import { useEffect, useState } from 'react';
import { sessionView, useSession } from '../../app/session';
import { api, errorMessage } from '../../lib/api';
import { Link } from '../../app/router';
import { BAR_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Card, Field, Notice, SectionLabel, SettingRow, Spinner, useAction } from '../../ui';
import { DemoDataCard } from './DemoDataCard';
import { DemoNumbersCard } from './DemoNumbersCard';
import { MyWhatsApp } from './MyWhatsApp';
import { NotificationsRow } from './Notifications';
import { PhoneSettings } from './PhoneSettings';
import { SurveyCard } from './SurveyCard';
import './settings.css';

export { MyWhatsApp };

export function SettingsPage() {
  const { me, signOut } = useSession();
  const phone = useMediaQuery(BAR_QUERY);
  if (phone) return <PhoneSettings />;
  if (!me) return null;
  if (sessionView(me).role === 'staff') {
    return (
      <div className="stack">
        <SectionLabel>This device</SectionLabel>
        <NotificationsRow />
        <Card>
          <Button variant="secondary" block onClick={() => void signOut()}>
            Sign out
          </Button>
        </Card>
      </div>
    );
  }
  return <AdminSettings onSignOut={() => void signOut()} />;
}

function AdminSettings({ onSignOut }: { onSignOut: () => void }) {
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    api('GET /api/settings').then(setSettings, (err) => setLoadError(errorMessage(err)));
  }, []);

  if (!settings) {
    return (
      <div className="stack">
        <SectionLabel>WhatsApp</SectionLabel>
        <MyWhatsApp />
        {loadError ? <Notice tone="error">{loadError}</Notice> : <Spinner />}
      </div>
    );
  }
  return (
    <div className="stack">
      <SectionLabel>This device</SectionLabel>
      <NotificationsRow />
      <SectionLabel>Connections</SectionLabel>
      <ConnectionsRow />
      <SectionLabel>WhatsApp</SectionLabel>
      <MyWhatsApp />
      <IgnoreCard settings={settings} onSaved={setSettings} />
      <SectionLabel>Patients</SectionLabel>
      <SurveyCard />
      <DemoDataCard />
      <DemoNumbersCard />
      <Card>
        <Button variant="secondary" block onClick={onSignOut}>
          Sign out
        </Button>
      </Card>
    </div>
  );
}

/** Everything the front desk talks to lives on its own screen (FD-83). */
function ConnectionsRow() {
  return (
    <SettingRow
      icon={Plug}
      tone="muted"
      title="Connections"
      sub="AI models, channels, practice systems and growth platforms"
      right={
        <Link to="/settings/integrations" className="btn btn--secondary btn--small" aria-label="Open integrations">
          Integrations <ChevronRight size={14} aria-hidden />
        </Link>
      }
    />
  );
}

function IgnoreCard({ settings, onSaved }: { settings: SettingsResponse; onSaved: (s: SettingsResponse) => void }) {
  const [text, setText] = useState(settings.ignore_numbers.join('\n'));
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);
  const save = useAction(async () => {
    setSaved(false);
    const numbers = text.split('\n').map((n) => n.trim()).filter(Boolean);
    const next = await api('PUT /api/settings/ignore-numbers', { body: { numbers } });
    onSaved(next);
    setText(next.ignore_numbers.join('\n'));
    setSaved(true);
  });
  const count = settings.ignore_numbers.length;
  return (
    <SettingRow
      icon={UserX}
      tone="muted"
      title="Never answer"
      sub={`${count} ${count === 1 ? 'number' : 'numbers'} on the ignore list`}
      right={
        <Button small variant="secondary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          Edit
        </Button>
      }
    >
      {open && (
        <div className="stack">
          <Field
            label="Numbers the business WhatsApp ignores"
            multiline
            rows={5}
            value={text}
            onChange={(v) => { setText(v); setSaved(false); }}
            hint="One number per line, with country code, e.g. +16025550123"
            placeholder="+16025550123"
          />
          <div>
            <Button variant="gold" busy={save.busy} onClick={() => void save.run()}>
              Save
            </Button>
          </div>
          {save.error && <Notice tone="error">{save.error}</Notice>}
          {saved && <Notice tone="ok">Saved.</Notice>}
        </div>
      )}
    </SettingRow>
  );
}
