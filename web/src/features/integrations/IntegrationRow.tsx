import type { CatalogProvider, IntegrationView } from '@contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { shortTime } from '../../lib/format';
import { Button, Field, Notice, Tag, Toggle, useAction } from '../../ui';
import { integrationsApi, refusalWords } from './api';
import { McpTools } from './McpTools';
import { badgeTone, NO_BAA, statusOf } from './model';
import { SecretField } from './SecretField';

/**
 * One integration: its provider, non-secret config, write-only secrets, enabled switch, status and Test. An MCP
 * connector adds its tools. A failed Test shows its class in words, never a provider message.
 */
export function IntegrationRow({ view, provider, dataMode, onChanged, children }: {
  view: IntegrationView;
  provider: CatalogProvider | undefined;
  dataMode: string;
  onChanged: (next?: IntegrationView) => void;
  /** what the row embeds below its fields: WhatsApp's link */
  children?: ReactNode;
}) {
  const fields = provider?.config ?? [];
  const saved = Object.fromEntries(fields.map((f) => [f.name, typeof view.config[f.name] === 'string' ? (view.config[f.name] as string) : '']));
  const [config, setConfig] = useState<Record<string, string>>(saved);
  const savedKey = JSON.stringify(saved);
  // A reload with new saved values replaces an untouched form.
  useEffect(() => setConfig(JSON.parse(savedKey) as Record<string, string>), [savedKey]);
  const dirty = JSON.stringify(config) !== savedKey;
  const [testFailure, setTestFailure] = useState<string | null>(null);

  const saveConfig = useAction(async () => onChanged(await integrationsApi.saveConfig(view.id, config)));
  const enable = useAction(async (on: boolean) => onChanged(await integrationsApi.setEnabled(view.id, on)));
  const test = useAction(async () => {
    setTestFailure(null);
    try {
      onChanged(await integrationsApi.test(view.id));
    } catch (err) {
      setTestFailure(refusalWords(err));
    }
  });

  const status = statusOf(view);
  const label = provider?.label ?? view.provider;
  const isMcp = view.kind === 'connector' && view.provider === 'mcp';

  return (
    <section className="ig-row" aria-label={view.name}>
      <div className="ig-row__head">
        <div className="ig-row__title">
          <strong>{view.name}</strong>
          <span className="muted small">
            {label}
            {view.role ? ` · ${view.role}` : ''}
          </span>
          {provider?.badge === 'no_baa' && <Tag tone={badgeTone(dataMode)}>{NO_BAA}</Tag>}
        </div>
        <div className="ig-row__state">
          <Tag tone={status.tone}>{status.label}</Tag>
          <Toggle checked={view.enabled} disabled={enable.busy} label="Enabled" onChange={(on) => void enable.run(on)} />
        </div>
      </div>

      {fields.length > 0 && (
        <div className="ig-row__fields">
          {fields.map((f) => (
            <Field
              key={f.name}
              label={f.label}
              type="text"
              inputMode={f.type === 'url' ? 'text' : undefined}
              autoComplete="off"
              value={config[f.name] ?? ''}
              onChange={(v) => setConfig((c) => ({ ...c, [f.name]: v }))}
            />
          ))}
          {dirty && (
            <div className="ig-row__save">
              <Button small variant="gold" busy={saveConfig.busy} onClick={() => void saveConfig.run()}>
                Save
              </Button>
            </div>
          )}
        </div>
      )}
      {saveConfig.error && <Notice tone="error">{saveConfig.error}</Notice>}

      {view.secrets.length > 0 && (
        <div className="ig-row__secrets">
          {view.secrets.map((s) => (
            <SecretField key={s.name} integrationId={view.id} secret={s} label={provider?.secret_labels[s.name] ?? s.name} onChanged={() => onChanged()} />
          ))}
        </div>
      )}

      <div className="ig-row__test">
        <span className="muted small">{view.last_tested_at ? `Last tested ${shortTime(view.last_tested_at)}` : 'Never tested'}</span>
        <Button small variant="secondary" busy={test.busy} onClick={() => void test.run()}>
          Test
        </Button>
      </div>
      {view.status === 'error' && !testFailure && <Notice tone="error">{status.label}</Notice>}
      {testFailure && <Notice tone="error">{testFailure}</Notice>}
      {enable.error && <Notice tone="error">{enable.error}</Notice>}

      {children}
      {isMcp && <McpTools integrationId={view.id} onChanged={() => onChanged()} />}
    </section>
  );
}
