import type { CheckResult, DemoLeadsResponse, LlmProvider, SettingsResponse } from '@contracts';
import { Database, FlaskConical, Server, Shuffle, Sparkles, UserRoundPlus, UserX } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { useSession } from '../../app/session';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, Field, Notice, SectionLabel, Select, SettingRow, Spinner, Tag, Toggle, useAction } from '../../ui';
import { MyWhatsApp } from './MyWhatsApp';
import { NotificationsRow } from './Notifications';
import './settings.css';

export { MyWhatsApp };

export function SettingsPage() {
  const { me, signOut } = useSession();
  if (!me) return null;
  if (me.role === 'agent') {
    return (
      <div className="stack">
        <SectionLabel>This device</SectionLabel>
        <NotificationsRow />
        <SectionLabel>WhatsApp</SectionLabel>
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
        <SectionLabel>WhatsApp</SectionLabel>
        <MyWhatsApp role="admin" />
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
      <McpCard settings={settings} />
      <PlaygroundRow />
      <BitrixCard />
      <SectionLabel>WhatsApp</SectionLabel>
      <MyWhatsApp role="admin" />
      <IgnoreCard settings={settings} onSaved={setSettings} />
      <SectionLabel>Leads</SectionLabel>
      <AutoAssignCard settings={settings} onChange={setSettings} />
      <DemoLeadsCard />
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
      sub="Round-robin when no portal agent matches"
      right={
        <Toggle
          checked={settings.auto_assign_round_robin}
          disabled={toggle.busy}
          onChange={(v) => void toggle.run(v)}
          label={<span className="sr-only">Round-robin when no portal agent matches</span>}
        />
      }
    >
      {toggle.error && <span className="field__error">{toggle.error}</span>}
    </SettingRow>
  );
}

function McpCard({ settings }: { settings: SettingsResponse }) {
  if (settings.mcp.length === 0) return <SettingRow icon={Server} tone="muted" title="Property data" sub="No MCP servers configured" />;
  return (
    <>
      {settings.mcp.map((s) => (
        <SettingRow
          key={s.name}
          icon={Server}
          tone="muted"
          title={s.name}
          sub={`${s.tool_count} ${s.tool_count === 1 ? 'tool' : 'tools'}`}
          right={<Tag tone={s.connected ? 'green' : 'orange'}>{s.connected ? 'Connected' : 'Disconnected'}</Tag>}
        >
          {s.error && <span className="field__error">{s.error}</span>}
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

function BitrixCard() {
  const [result, setResult] = useState<{ ok: true } | { ok: false; error: string } | null>(null);
  const test = useAction(async () => {
    setResult(null);
    setResult(await api('POST /api/settings/bitrix/test'));
  });
  return (
    <SettingRow
      icon={Database}
      tone="muted"
      title="Bitrix24"
      sub="Check the link to the CRM"
      right={
        <Button small variant="secondary" busy={test.busy} onClick={() => void test.run()}>
          Test Bitrix
        </Button>
      }
    >
      {(result || test.error) && (
        <div className="stack">
          {result?.ok && <Notice tone="ok">Bitrix answered.</Notice>}
          {result && !result.ok && <Notice tone="error">{result.error}</Notice>}
          {test.error && <Notice tone="error">{test.error}</Notice>}
        </div>
      )}
    </SettingRow>
  );
}

/** Made-up leads about the real inventory, for showing the app (LD-26). */
function DemoLeadsCard() {
  const [demo, setDemo] = useState<DemoLeadsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  useEffect(() => {
    api('GET /api/demo-leads').then(setDemo, (err) => setLoadError(errorMessage(err)));
  }, []);
  const add = useAction(async () => setDemo(await api('POST /api/demo-leads')));
  const remove = useAction(async () => {
    setDemo(await api('DELETE /api/demo-leads'));
    setConfirmRemove(false);
  });
  const count = demo?.count ?? null;
  const sub =
    demo === null
      ? 'Made-up leads and agents about your real listings'
      : demo.count === 0
        ? 'None yet: add made-up leads about your real listings, worked by 5 demo agents'
        : `${demo.count} leads and ${demo.agents} agents, tagged Demo`;
  return (
    <SettingRow
      icon={UserRoundPlus}
      tone="muted"
      title="Demo leads"
      sub={sub}
      right={
        count === 0 ? (
          <Button small variant="secondary" busy={add.busy} onClick={() => void add.run()}>
            Add demo data
          </Button>
        ) : count ? (
          <Button small variant="ghost" onClick={() => setConfirmRemove(true)}>
            Remove
          </Button>
        ) : null
      }
    >
      {(loadError || add.error || remove.error || confirmRemove || count === 0) && (
        <div className="stack">
          {count === 0 && !add.error && (
            <span className="muted small">
              20 recent leads plus 50 from the last 8 weeks handed to demo agents, so Reports has something to show. Nothing is
              messaged or sent to Bitrix, and Reports count them until you remove them.
            </span>
          )}
          {confirmRemove && (
            <Notice tone="warn">
              <div className="stack">
                <span>Remove all {count} demo leads, their chats and the {demo?.agents ?? 0} demo agents? Real leads and agents are not touched.</span>
                <div className="btn-row">
                  <Button variant="danger" busy={remove.busy} onClick={() => void remove.run()}>
                    Yes, remove
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirmRemove(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            </Notice>
          )}
          {loadError && <Notice tone="error">{loadError}</Notice>}
          {add.error && <Notice tone="error">{add.error}</Notice>}
          {remove.error && <Notice tone="error">{remove.error}</Notice>}
        </div>
      )}
    </SettingRow>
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
            hint="One number per line, with country code, e.g. +971501234567"
            placeholder="+971501234567"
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
