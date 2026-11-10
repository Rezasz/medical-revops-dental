import type { CheckResult, ConnectorStatus, LlmProvider, SettingsResponse } from '@contracts';
import { FlaskConical, Server, Shuffle, Sparkles, UserX } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { sessionView, useSession } from '../../app/session';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, Field, Notice, SectionLabel, Select, SettingRow, Spinner, Tag, Toggle, useAction } from '../../ui';
import type { Tone } from '../../lib/format';
import { MyWhatsApp } from './MyWhatsApp';
import { NotificationsRow } from './Notifications';
import './settings.css';

export { MyWhatsApp };

export function SettingsPage() {
  const { me, signOut } = useSession();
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

const PROVIDERS: { value: LlmProvider; label: string }[] = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'deepinfra', label: 'DeepInfra' },
];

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
      <LlmCard settings={settings} onSaved={setSettings} />
      <ConnectorsCard settings={settings} />
      <PlaygroundRow />
      <SectionLabel>WhatsApp</SectionLabel>
      <MyWhatsApp />
      <IgnoreCard settings={settings} onSaved={setSettings} />
      <SectionLabel>Leads</SectionLabel>
      <AutoAssignCard settings={settings} onChange={setSettings} />
      <Card>
        <Button variant="secondary" block onClick={onSignOut}>
          Sign out
        </Button>
      </Card>
    </div>
  );
}

function LlmCard({ settings, onSaved }: { settings: SettingsResponse; onSaved: (s: SettingsResponse) => void }) {
  const [provider, setProvider] = useState<LlmProvider>(settings.llm_provider);
  const [model, setModel] = useState(settings.llm_model);
  const [checkResult, setCheckResult] = useState<CheckResult | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useState(false);

  const configured = settings.providers_configured[provider];
  const reset = () => {
    setCheckResult(null);
    setSaveError(null);
    setSaved(false);
  };

  const check = useAction(async () => {
    reset();
    setCheckResult(await api('POST /api/settings/llm/check', { body: { provider, model: model.trim() } }));
  });
  const save = useAction(async () => {
    reset();
    const res = await api('PUT /api/settings/llm', { body: { provider, model: model.trim() } });
    if (res.ok) {
      onSaved(res.settings);
      setSaved(true);
    } else {
      setSaveError(res.error);
    }
  });

  const savedProvider = PROVIDERS.find((p) => p.value === settings.llm_provider)?.label ?? settings.llm_provider;
  return (
    <SettingRow
      icon={Sparkles}
      tone="gold"
      title={`${savedProvider} · ${settings.llm_model}`}
      sub="AI provider and model in use"
      right={
        <Button small variant="secondary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          Change
        </Button>
      }
    >
      {open && (
        <div className="stack">
          <Select
            label="Provider"
            value={provider}
            onChange={(v) => {
              setProvider(v);
              reset();
            }}
            options={PROVIDERS.map((p) => ({ ...p, label: settings.providers_configured[p.value] ? p.label : `${p.label} (no API key in .env)` }))}
          />
          {!configured && <Notice tone="warn">No API key in .env for this provider. Add it on the server and restart.</Notice>}
          <Field label="Model" value={model} onChange={(v) => { setModel(v); reset(); }} autoComplete="off" />
          <div className="btn-row">
            <Button variant="secondary" busy={check.busy} disabled={!model.trim() || !configured} onClick={() => void check.run()}>
              Check
            </Button>
            <Button variant="gold" busy={save.busy} disabled={!model.trim() || !configured} onClick={() => void save.run()}>
              Save
            </Button>
          </div>
          {checkResult?.ok && <Notice tone="ok">Model answered in {checkResult.latency_ms} ms.</Notice>}
          {checkResult && !checkResult.ok && <Notice tone="error">{checkResult.error}</Notice>}
          {saveError && <Notice tone="error">Not saved: {saveError}</Notice>}
          {saved && <Notice tone="ok">Saved.</Notice>}
          {(check.error ?? save.error) && <Notice tone="error">{check.error ?? save.error}</Notice>}
          <span className="muted small">Check and Save send one small tool-call request. A model that fails is not saved.</span>
        </div>
      )}
    </SettingRow>
  );
}

function AutoAssignCard({ settings, onChange }: { settings: SettingsResponse; onChange: (s: SettingsResponse) => void }) {
  const toggle = useAction(async (enabled: boolean) => onChange(await api('PUT /api/settings/auto-assign', { body: { enabled } })));
  return (
    <SettingRow
      icon={Shuffle}
      tone="teal"
      title="Auto-assign"
      sub="Round-robin among the agents for the lead's type"
      right={
        <Toggle
          checked={settings.auto_assign_round_robin}
          disabled={toggle.busy}
          onChange={(v) => void toggle.run(v)}
          label={<span className="sr-only">Round-robin among the agents for the lead's type</span>}
        />
      }
    >
      {toggle.error && <span className="field__error">{toggle.error}</span>}
    </SettingRow>
  );
}

const CONNECTOR_STATES: Record<ConnectorStatus['state'], { label: string; tone: Tone }> = {
  missing: { label: 'Not set up', tone: 'muted' },
  disabled: { label: 'Off', tone: 'muted' },
  untested: { label: 'Not tested', tone: 'gold' },
  ok: { label: 'Working', tone: 'green' },
  error: { label: 'Failing', tone: 'orange' },
};

function ConnectorsCard({ settings }: { settings: SettingsResponse }) {
  return (
    <>
      {settings.connectors.map((c) => (
        <SettingRow
          key={c.role}
          icon={Server}
          tone="muted"
          title={c.label}
          sub={c.name ?? 'No connector'}
          right={<Tag tone={CONNECTOR_STATES[c.state].tone}>{CONNECTOR_STATES[c.state].label}</Tag>}
        >
          {c.last_test_summary && <span className="muted small">{c.last_test_summary}</span>}
        </SettingRow>
      ))}
    </>
  );
}

function PlaygroundRow() {
  return (
    <SettingRow
      icon={FlaskConical}
      tone="gold"
      title="Playground"
      sub="Chat with the AI and run the property tools by hand"
      right={
        <Link to="/playground" className="btn btn--small btn--secondary">
          Open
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
