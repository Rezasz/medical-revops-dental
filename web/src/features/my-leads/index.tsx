import { AGENT_SETTABLE_STATUSES, type AgentSettableStatus, type LeadDetail } from '@contracts';
import { useEffect, useState } from 'react';
import { navigate } from '../../app/router';
import { api } from '../../lib/api';
import { SOURCE_LABELS, STATUS_LABELS, fullTime, shortTime } from '../../lib/format';
import { Avatar, Button, Card, CategoryTag, Empty, Notice, Spinner, StatusTag, Transcript, useAction } from '../../ui';
import './my-leads.css';
import { usePolling } from './usePolling';

export function MyLeadsPage() {
  const { data: leads, error } = usePolling(() => api('GET /api/leads', { query: {} }), []);

  return (
    <div className="stack">
      {/* AgentCard (LD-10) */}
      {error && <Notice tone="error">{error}</Notice>}
      {!leads && !error && <Spinner />}
      {leads && leads.length === 0 && <Empty>No leads assigned to you yet.</Empty>}
      {leads?.map((lead) => (
        <Card key={lead.id} className="lead-card" onClick={() => navigate(`/my-leads/${lead.id}`)}>
          <div className="row lead-card__head">
            <Avatar name={lead.name ?? lead.phone} />
            <div className="lead-card__who">
              <strong dir="auto">{lead.name ?? lead.phone}</strong>
              <span className="muted small">{SOURCE_LABELS[lead.source]}</span>
            </div>
            <span className="muted small">{shortTime(lead.last_message_at ?? lead.created_at)}</span>
          </div>
          {lead.last_message_text && (
            <p className="lead-card__preview muted" dir="auto">
              {lead.last_message_text}
            </p>
          )}
          <div className="tags">
            <CategoryTag category={lead.category} />
            <StatusTag status={lead.status} />
          </div>
        </Card>
      ))}
    </div>
  );
}

export function MyLeadDetailPage({ id }: { id: number }) {
  const params = { id: String(id) };
  const { data, error, set } = usePolling(() => api('GET /api/leads/:id', { params }), [id]);
  if (!data) return error ? <Notice tone="error">{error}</Notice> : <Spinner />;
  return <Detail detail={data} onChange={set} loadError={error} params={params} />;
}

// Won and Lost close the lead, so they ask first.
const NEEDS_CONFIRM: AgentSettableStatus[] = ['won', 'lost'];

function Detail({ detail, onChange, loadError, params }: {
  detail: LeadDetail;
  onChange: (d: LeadDetail) => void;
  loadError: string | null;
  params: { id: string };
}) {
  const { lead, fields, messages } = detail;
  const [confirm, setConfirm] = useState<AgentSettableStatus | null>(null);
  const setStatus = useAction(async (status: AgentSettableStatus) => {
    onChange(await api('POST /api/leads/:id/status', { params, body: { status } }));
    setConfirm(null);
  });
  useEffect(() => setConfirm(null), [lead.status]);

  const pick = (status: AgentSettableStatus) => {
    if (NEEDS_CONFIRM.includes(status)) setConfirm(status);
    else void setStatus.run(status);
  };

  return (
    <div className="stack">
      {loadError && <Notice tone="error">{loadError}</Notice>}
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
          <dt>Created</dt>
          <dd>{fullTime(lead.created_at)}</dd>
        </dl>
        {lead.summary && (
          <p dir="auto" style={{ marginBottom: 0 }}>
            {lead.summary}
          </p>
        )}
      </Card>

      <Card title="Update status">
        <div className="stack">
          <div className="status-buttons">
            {AGENT_SETTABLE_STATUSES.map((s) => (
              <Button
                key={s}
                variant={s === lead.status ? 'gold' : 'secondary'}
                disabled={s === lead.status || setStatus.busy}
                aria-pressed={s === lead.status}
                onClick={() => pick(s)}
              >
                {STATUS_LABELS[s]}
              </Button>
            ))}
          </div>
          {confirm && (
            <Notice tone="warn">
              <div className="stack">
                <span>Mark this lead as {STATUS_LABELS[confirm]}?</span>
                <div className="btn-row">
                  <Button variant={confirm === 'lost' ? 'danger' : 'primary'} busy={setStatus.busy} onClick={() => void setStatus.run(confirm)}>
                    Yes, {STATUS_LABELS[confirm]}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirm(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            </Notice>
          )}
          {setStatus.error && <Notice tone="error">{setStatus.error}</Notice>}
        </div>
      </Card>

      <Card title="Collected fields">
        {fields.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No fields for this lead.
          </p>
        ) : (
          <dl className="detail-grid">
            {fields.map((f) => {
              const value = lead.collected[f.key];
              return (
                <div key={f.key} style={{ display: 'contents' }}>
                  <dt>{f.label}</dt>
                  <dd dir="auto">{value ? value : <span className="muted">–</span>}</dd>
                </div>
              );
            })}
          </dl>
        )}
      </Card>

      <Card title="Conversation">
        <Transcript messages={messages} leadName={lead.name} />
      </Card>
    </div>
  );
}
