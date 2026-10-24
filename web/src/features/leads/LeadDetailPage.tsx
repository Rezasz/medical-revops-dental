import type { LeadDetail } from '@contracts';
import { useState } from 'react';
import { api } from '../../lib/api';
import { SOURCE_LABELS, fullTime } from '../../lib/format';
import { Button, Card, CategoryTag, Field, Notice, Select, Spinner, StatusTag, Transcript, useAction } from '../../ui';
import './leads.css';
import { usePolling } from './usePolling';

export function LeadDetailPage({ id }: { id: number }) {
  const params = { id: String(id) };
  const { data, error, set } = usePolling(() => api('GET /api/leads/:id', { params }), [id]);

  if (!data) return error ? <Notice tone="error">{error}</Notice> : <Spinner />;
  return <Detail detail={data} onChange={set} loadError={error} params={params} />;
}

function Detail({ detail, onChange, loadError, params }: {
  detail: LeadDetail;
  onChange: (d: LeadDetail) => void;
  loadError: string | null;
  params: { id: string };
}) {
  const { lead, agent, fields, messages, ai_paused } = detail;
  const [agentId, setAgentId] = useState('');
  const [text, setText] = useState('');
  const [confirmPersonal, setConfirmPersonal] = useState(false);

  const agents = usePolling(() => api('GET /api/agents'), [], 60_000);
  const activeAgents = (agents.data ?? []).filter((a) => a.active);

  const pause = useAction(async () => onChange(await api(ai_paused ? 'POST /api/leads/:id/resume-ai' : 'POST /api/leads/:id/pause-ai', { params })));
  const assign = useAction(async () => {
    onChange(await api('POST /api/leads/:id/assign', { params, body: { agent_id: Number(agentId) } }));
    setAgentId('');
  });
  const send = useAction(async () => {
    onChange(await api('POST /api/leads/:id/messages', { params, body: { text: text.trim() } }));
    setText('');
  });
  const personal = useAction(async () => {
    onChange(await api('POST /api/leads/:id/personal', { params }));
    setConfirmPersonal(false);
  });
  const retry = useAction(async () => onChange(await api('POST /api/leads/:id/bitrix-retry', { params })));

  return (
    <div className="stack">
      {loadError && <Notice tone="error">{loadError}</Notice>}
      {lead.attention_reason && <Notice tone="warn">Needs you: {lead.attention_reason}</Notice>}
      {lead.bitrix_sync_error && (
        <Notice tone="error">
          <div className="row">
            <span className="spacer">Bitrix sync failed – {lead.bitrix_sync_error}</span>
            <Button small variant="secondary" busy={retry.busy} onClick={() => void retry.run()}>
              Retry
            </Button>
          </div>
          {retry.error && <div>{retry.error}</div>}
        </Notice>
      )}

      <Card>
        <h2 className="serif" dir="auto" style={{ margin: 0 }}>
          {lead.name ?? lead.phone}
        </h2>
        <div className="tags" style={{ margin: '8px 0 12px' }}>
          <CategoryTag category={lead.category} />
          <StatusTag status={lead.status} />
        </div>
        <dl className="detail-grid">
          <dt>Phone</dt>
          <dd>
            <a href={`tel:${lead.phone}`}>{lead.phone}</a>
          </dd>
          {lead.email && (
            <>
              <dt>Email</dt>
              <dd>
                <a href={`mailto:${lead.email}`}>{lead.email}</a>
              </dd>
            </>
          )}
          <dt>Source</dt>
          <dd>{SOURCE_LABELS[lead.source]}</dd>
          {lead.listing_ref && (
            <>
              <dt>Listing</dt>
              <dd>{lead.listing_ref}</dd>
            </>
          )}
          <dt>Agent</dt>
          <dd>{agent ? `${agent.first_name} ${agent.last_name}` : 'Not assigned'}</dd>
          <dt>Created</dt>
          <dd>{fullTime(lead.created_at)}</dd>
          {ai_paused && (
            <>
              <dt>AI</dt>
              <dd>Paused</dd>
            </>
          )}
        </dl>
        {lead.summary && (
          <p dir="auto" style={{ marginBottom: 0 }}>
            {lead.summary}
          </p>
        )}
      </Card>

      <Card title="Collected fields">
        {fields.length === 0 ? (
          <p className="muted">No playbook fields for this lead.</p>
        ) : (
          <dl className="detail-grid">
            {fields.map((f) => {
              const value = lead.collected[f.key];
              return (
                <div key={f.key} style={{ display: 'contents' }}>
                  <dt>{f.label}</dt>
                  <dd dir="auto">
                    {value ? value : <span className={f.required ? 'field-missing' : 'muted'}>{f.required ? 'Missing (required)' : '–'}</span>}
                  </dd>
                </div>
              );
            })}
          </dl>
        )}
      </Card>

      <Card title="Actions">
        <div className="stack">
          <div>
            <Button variant="secondary" busy={pause.busy} onClick={() => void pause.run()}>
              {ai_paused ? 'Resume AI' : 'Pause AI'}
            </Button>
            {pause.error && <span className="field__error">{pause.error}</span>}
          </div>

          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div className="spacer">
              <Select
                label="Assign agent"
                value={agentId}
                onChange={setAgentId}
                options={[
                  { value: '', label: 'Choose an agent' },
                  ...activeAgents.map((a) => ({ value: String(a.id), label: `${a.first_name} ${a.last_name}` })),
                ]}
              />
            </div>
            <Button busy={assign.busy} disabled={!agentId} onClick={() => void assign.run()}>
              Assign
            </Button>
          </div>
          {assign.error && <span className="field__error">{assign.error}</span>}

          {lead.status !== 'personal' &&
            (confirmPersonal ? (
              <Notice tone="warn">
                <div className="stack">
                  <span>Mark this lead as personal? The AI stops and the lead is closed.</span>
                  <div className="btn-row">
                    <Button variant="danger" busy={personal.busy} onClick={() => void personal.run()}>
                      Yes, mark personal
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirmPersonal(false)}>
                      Cancel
                    </Button>
                  </div>
                  {personal.error && <span className="field__error">{personal.error}</span>}
                </div>
              </Notice>
            ) : (
              <div>
                <Button variant="ghost" onClick={() => setConfirmPersonal(true)}>
                  Mark personal
                </Button>
              </div>
            ))}
        </div>
      </Card>

      <Card title="Transcript">
        <Transcript messages={messages} leadName={lead.name} />
      </Card>

      <Card title="Send as admin">
        <div className="stack">
          <Field label="Message" multiline rows={3} dir="auto" value={text} onChange={setText} error={send.error} hint="Sending pauses the AI for this lead" />
          <div>
            <Button busy={send.busy} disabled={!text.trim()} onClick={() => void send.run()}>
              Send
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
