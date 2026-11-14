import type { CatalogProvider, IntegrationView } from '@contracts';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Button, Field, Notice, Select, useAction } from '../../ui';
import { integrationsApi } from './api';

/**
 * Adds a row of one of the category's providers: its name, role and config. Its secrets are set on the row once it
 * exists, so a key is only ever typed into a write-only field.
 */
export function AddIntegration({ providers, role, label = 'Add', onCreated }: {
  providers: CatalogProvider[];
  /** a missing connector role: the provider's role is fixed to it */
  role?: string;
  label?: string;
  onCreated: (v: IntegrationView) => void;
}) {
  const offered = providers.filter((p) => !p.built_in && (role === undefined || p.roles.includes(role)));
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState(offered[0]?.provider ?? '');
  const spec = offered.find((p) => p.provider === provider);
  const [pickedRole, setPickedRole] = useState(role ?? spec?.roles[0] ?? '');
  const [name, setName] = useState('');
  const [config, setConfig] = useState<Record<string, string>>({});

  const create = useAction(async () => {
    const roleOut = role ?? (spec && spec.roles.length > 0 ? pickedRole || spec.roles[0] : undefined);
    const body = {
      kind: spec!.kind,
      provider,
      name: name.trim(),
      ...(roleOut ? { role: roleOut } : {}),
      config: Object.fromEntries((spec?.config ?? []).map((f) => [f.name, (config[f.name] ?? '').trim()]).filter(([, v]) => v !== '')),
    };
    const made = await integrationsApi.create(body);
    setOpen(false);
    setName('');
    setConfig({});
    onCreated(made);
  });

  if (offered.length === 0) return null;
  if (!open) {
    return (
      <Button small variant="secondary" onClick={() => setOpen(true)}>
        <Plus size={14} aria-hidden /> {label}
      </Button>
    );
  }
  return (
    <div className="ig-add">
      <div className="ig-row__fields">
        {offered.length > 1 && (
          <Select
            label="Provider"
            value={provider}
            options={offered.map((p) => ({ value: p.provider, label: p.label }))}
            onChange={(v) => {
              setProvider(v);
              setPickedRole(role ?? offered.find((p) => p.provider === v)?.roles[0] ?? '');
            }}
          />
        )}
        {role === undefined && spec && spec.roles.length > 1 && (
          <Select label="Role" value={pickedRole} options={spec.roles.map((r) => ({ value: r, label: r }))} onChange={setPickedRole} />
        )}
        <Field label="Name" value={name} onChange={setName} maxLength={80} autoComplete="off" />
        {(spec?.config ?? []).map((f) => (
          <Field key={f.name} label={f.label} value={config[f.name] ?? ''} autoComplete="off" onChange={(v) => setConfig((c) => ({ ...c, [f.name]: v }))} />
        ))}
      </div>
      <div className="row">
        <Button small variant="gold" busy={create.busy} disabled={!spec || name.trim() === ''} onClick={() => void create.run()}>
          Add {spec?.label ?? ''}
        </Button>
        <Button small variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      {create.error && <Notice tone="error">{create.error}</Notice>}
    </div>
  );
}
