import type { ConnectorStatus, IntegrationView, ModelsView } from '@contracts';
import { MessageCircle, Server } from 'lucide-react';
import type { Tone } from '../../lib/format';
import { SectionLabel, SettingRow, Tag } from '../../ui';
import { MyWhatsApp } from '../settings/MyWhatsApp';
import { AddIntegration } from './AddIntegration';
import { IntegrationRow } from './IntegrationRow';
import { badgeTone, errorLabel, NO_BAA, type CategoryView } from './model';
import { Models } from './Models';
import { ToolPanel } from './ToolPanel';

const ROLE_STATES: Record<ConnectorStatus['state'], { label: string; tone: Tone }> = {
  missing: { label: 'Not set up', tone: 'muted' },
  disabled: { label: 'Off', tone: 'muted' },
  untested: { label: 'Not tested', tone: 'gold' },
  ok: { label: 'Working', tone: 'green' },
  error: { label: 'Failing', tone: 'orange' },
};

/** One of the four categories: its rows, and what it adds (the models, WhatsApp's link, each connector role). */
export function Category({ category, dataMode, models, onChanged, onModels }: {
  category: CategoryView;
  dataMode: string;
  models: ModelsView | null;
  onChanged: (next?: IntegrationView) => void;
  onModels: (v: ModelsView) => void;
}) {
  const providerOf = (v: IntegrationView) => category.providers.find((p) => p.provider === v.provider);
  // WhatsApp's row embeds its QR link, as the Settings page shows it.
  const row = (v: IntegrationView) => (
    <IntegrationRow key={v.id} view={v} provider={providerOf(v)} dataMode={dataMode} onChanged={onChanged}>
      {v.provider === 'whatsapp_business' && <MyWhatsApp />}
    </IntegrationRow>
  );
  const add = <AddIntegration providers={category.providers} onCreated={onChanged} />;

  if (category.key === 'practice' || category.key === 'growth') {
    const placed = new Set(category.roles.map((r) => r.role));
    return (
      <section className="ig-category" aria-labelledby={`ig-${category.key}`}>
        <SectionLabel>
          <span id={`ig-${category.key}`}>{category.label}</span>
        </SectionLabel>
        {category.roles.map((r) => {
          const mine = category.rows.filter((v) => v.role === r.role);
          const state = ROLE_STATES[r.state];
          return (
            <div key={r.role} className="ig-role">
              <SettingRow
                icon={Server}
                tone="muted"
                title={r.label}
                sub={r.state === 'error' ? errorLabel(r.last_error_class, r.last_test_summary) : (r.name ?? 'No connector')}
                right={<Tag tone={state.tone}>{state.label}</Tag>}
              >
                {mine.length === 0 && <AddIntegration providers={category.providers} role={r.role} label="Add connector" onCreated={onChanged} />}
              </SettingRow>
              {mine.map(row)}
            </div>
          );
        })}
        {category.rows.filter((v) => !placed.has(v.role ?? '')).map(row)}
        <ToolPanel roles={category.roles.map((r) => r.role)} />
      </section>
    );
  }

  // Without a WhatsApp row, the link still shows, with its badge.
  const whatsapp = category.rows.some((v) => v.provider === 'whatsapp_business') ? undefined : category.providers.find((p) => p.provider === 'whatsapp_business');
  const builtIn = category.providers.filter((p) => p.built_in && !category.rows.some((v) => v.provider === p.provider));
  return (
    <section className="ig-category" aria-labelledby={`ig-${category.key}`}>
      <SectionLabel>
        <span id={`ig-${category.key}`}>{category.label}</span>
      </SectionLabel>
      {category.rows.map(row)}
      {category.key === 'ai' && category.rows.length === 0 && <p className="muted small">No AI provider yet. Add OpenAI or DeepInfra, then set its key.</p>}
      {whatsapp && (
        <div className="ig-whatsapp">
          <div className="ig-whatsapp__head">
            <MessageCircle size={18} aria-hidden />
            <strong>{whatsapp.label}</strong>
            {whatsapp.badge === 'no_baa' && <Tag tone={badgeTone(dataMode)}>{NO_BAA}</Tag>}
          </div>
          <MyWhatsApp />
        </div>
      )}
      {builtIn.map((p) => (
        <SettingRow key={p.provider} icon={MessageCircle} tone="muted" title={p.label} sub="Part of the app: nothing to connect" right={<Tag tone="teal">Built in</Tag>} />
      ))}
      <div className="ig-category__add">{add}</div>
      {category.key === 'ai' && models && <Models view={models} onSaved={onModels} />}
    </section>
  );
}
