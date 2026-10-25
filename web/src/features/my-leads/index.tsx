import { AGENT_SETTABLE_STATUSES, type AgentSettableStatus, type LeadDetail } from '@contracts';
import { useEffect, useState } from 'react';
import { TopbarExtra } from '../../app/Shell';
import { api } from '../../lib/api';
import { SOURCE_LABELS, STATUS_LABELS, fullTime } from '../../lib/format';
import { Avatar, Button, Card, CategoryName, CategoryTag, CollectedChips, Empty, Notice, SectionLabel, Spinner, StatusTag, Transcript, useAction } from '../../ui';
import { LeadCard } from '../leads/LeadCard';
import { MyCard } from './MyCard';
import './my-leads.css';
import { usePolling } from './usePolling';

export function MyLeadsPage() {
  const { data: leads, error } = usePolling(() => api('GET /api/leads', { query: {} }), []);

  return (
    <div className="stack">
      <MyCard />
      {error && <Notice tone="error">{error}</Notice>}
      {!leads && !error && <Spinner />}
      {leads && leads.length === 0 && <Empty>No leads assigned to you yet.</Empty>}
      {leads?.map((lead) => (
        <LeadCard key={lead.id} lead={lead} to={`/my-leads/${lead.id}`} extras={false} />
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
      <TopbarExtra>
        <div className="lead-head">
          <Avatar name={lead.name ?? lead.phone} size={44} category={lead.category} />
          <div className="lead-head__text">
            <span className="lead-head__name" dir="auto">
              {lead.name ?? lead.phone}
            </span>
            <span className="lead-head__status">
              {STATUS_LABELS[lead.status]} · <CategoryName category={lead.category} />
            </span>
          </div>
        </div>
      </TopbarExtra>
      {loadError && <Notice tone="error">{loadError}</Notice>}
      {fields.length > 0 && (
        <div className="chat-details">
          <CollectedChips fields={fields} collected={lead.collected} />
        </div>
      )}
      <Card>
        <div className="tags" style={{ marginBottom: 12 }}>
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

      <SectionLabel>Conversation</SectionLabel>
      <Transcript messages={messages} leadName={lead.name} />
    </div>
  );
}
