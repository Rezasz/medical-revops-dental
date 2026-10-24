import type { CheckResult, LlmProvider, SettingsResponse } from '@contracts';
import { useEffect, useState } from 'react';
import { useSession } from '../../app/session';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, Field, Notice, Select, Spinner, Tag, Toggle, useAction } from '../../ui';
import { MyWhatsApp } from './MyWhatsApp';
import './settings.css';

export { MyWhatsApp };

export function SettingsPage() {
  const { me, signOut } = useSession();
  if (!me) return null;
  if (me.role === 'agent') {
    return (
      <div className="stack">
        <MyWhatsApp role="agent" />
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
        <MyWhatsApp role="admin" />
        {loadError ? <Notice tone="error">{loadError}</Notice> : <Spinner />}
      </div>
    );
  }
  return (
    <div className="stack">
      <MyWhatsApp role="admin" />
      <LlmCard settings={settings} onSaved={setSettings} />
      <AutoAssignCard settings={settings} onChange={setSettings} />
      <McpCard settings={settings} />
      <BitrixCard />
      <IgnoreCard settings={settings} onSaved={setSettings} />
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

  return (
    <Card title="AI provider">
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
          <Button busy={save.busy} disabled={!model.trim() || !configured} onClick={() => void save.run()}>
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
    </Card>
  );
}

function AutoAssignCard({ settings, onChange }: { settings: SettingsResponse; onChange: (s: SettingsResponse) => void }) {
  const toggle = useAction(async (enabled: boolean) => onChange(await api('PUT /api/settings/auto-assign', { body: { enabled } })));
  return (
    <Card title="Auto-assign">
      <Toggle
        checked={settings.auto_assign_round_robin}
        disabled={toggle.busy}
        onChange={(v) => void toggle.run(v)}
        label="Round-robin when no portal agent matches"
      />
      {toggle.error && <span className="field__error">{toggle.error}</span>}
    </Card>
  );
}

function McpCard({ settings }: { settings: SettingsResponse }) {
  return (
    <Card title="MCP servers">
      {settings.mcp.length === 0 && <p className="muted" style={{ margin: 0 }}>No MCP servers configured.</p>}
      {settings.mcp.map((s) => (
        <div key={s.name} className="mcp-row">
          <div className="row">
            <strong className="spacer">{s.name}</strong>
            <Tag tone={s.connected ? 'green' : 'orange'}>{s.connected ? 'Connected' : 'Disconnected'}</Tag>
          </div>
          <span className="muted small">{s.tool_count} tools</span>
          {s.error && <span className="field__error">{s.error}</span>}
        </div>
      ))}
    </Card>
  );
}

function BitrixCard() {
  const [result, setResult] = useState<{ ok: true } | { ok: false; error: string } | null>(null);
  const test = useAction(async () => {
    setResult(null);
    setResult(await api('POST /api/settings/bitrix/test'));
  });
  return (
    <Card title="Bitrix24">
      <div className="stack">
        <div>
          <Button variant="secondary" busy={test.busy} onClick={() => void test.run()}>
            Test Bitrix
          </Button>
        </div>
        {result?.ok && <Notice tone="ok">Bitrix answered.</Notice>}
        {result && !result.ok && <Notice tone="error">{result.error}</Notice>}
        {test.error && <Notice tone="error">{test.error}</Notice>}
      </div>
    </Card>
  );
}

function IgnoreCard({ settings, onSaved }: { settings: SettingsResponse; onSaved: (s: SettingsResponse) => void }) {
  const [text, setText] = useState(settings.ignore_numbers.join('\n'));
  const [saved, setSaved] = useState(false);
  const save = useAction(async () => {
    setSaved(false);
    const numbers = text.split('\n').map((n) => n.trim()).filter(Boolean);
    const next = await api('PUT /api/settings/ignore-numbers', { body: { numbers } });
    onSaved(next);
    setText(next.ignore_numbers.join('\n'));
    setSaved(true);
  });
  return (
    <Card title="Ignore list">
      <div className="stack">
        <Field
          label="Numbers the business WhatsApp ignores"
          multiline
          rows={5}
          value={text}
          onChange={(v) => { setText(v); setSaved(false); }}
          hint="One number per line, with country code, e.g. +971501234567"
          placeholder="+971501234567"
        />
        <div>
          <Button busy={save.busy} onClick={() => void save.run()}>
            Save
          </Button>
        </div>
        {save.error && <Notice tone="error">{save.error}</Notice>}
        {saved && <Notice tone="ok">Saved.</Notice>}
      </div>
    </Card>
  );
}
