import type { LeadDetail } from '@contracts';
import { Pause, Play, SendHorizontal } from 'lucide-react';
import { useState } from 'react';
import { TopbarExtra } from '../../app/Shell';
import { api } from '../../lib/api';
import { SOURCE_LABELS, STATUS_LABELS, fullTime } from '../../lib/format';
import { Avatar, Button, Card, CategoryName, CollectedChips, Notice, Select, Spinner, StatusTag, CategoryTag, Tag, Transcript, useAction } from '../../ui';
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
  const activeAgents = (agents.data ?? []).filter((a) => a.active && !a.demo);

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

  const aiLine = ai_paused ? 'AI paused' : lead.status === 'chatting' ? 'AI replying' : STATUS_LABELS[lead.status];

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
              <span className={`lead-head__dot ${ai_paused ? 'lead-head__dot--paused' : ''}`} aria-hidden />
              {aiLine} · <CategoryName category={lead.category} />
            </span>
          </div>
        </div>
      </TopbarExtra>

      {loadError && <Notice tone="error">{loadError}</Notice>}
      {lead.demo && (
        <Notice>Demo lead: made up to show the app with a real listing. Nothing is sent to it, and it is not in Bitrix or the reports.</Notice>
      )}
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

      {fields.length > 0 && (
        <div className="chat-details">
          <CollectedChips fields={fields} collected={lead.collected} />
        </div>
      )}

      <Transcript messages={messages} leadName={lead.name} />

      {/* A demo lead is for looking at; the server refuses every action on it anyway. */}
      {!lead.demo && (
        <div className="composer-wrap">
          {pause.error && <span className="field__error">{pause.error}</span>}
          {send.error && <span className="field__error">{send.error}</span>}
          <div className="composer">
            <button
              type="button"
              className="round-btn"
              aria-label={ai_paused ? 'Resume AI' : 'Pause AI'}
              title={ai_paused ? 'Resume AI' : 'Pause AI'}
              disabled={pause.busy}
              onClick={() => void pause.run()}
            >
              {ai_paused ? <Play size={18} /> : <Pause size={18} />}
            </button>
            <textarea
              className="composer__input"
              rows={1}
              dir="auto"
              placeholder="Message as admin…"
              aria-label="Message as admin"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // Desktop shortcut; plain Enter keeps adding lines, as on the phone.
                if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
                e.preventDefault();
                if (text.trim() && !send.busy) void send.run();
              }}
            />
            <button type="button" className="round-btn round-btn--gold" aria-label="Send message" disabled={send.busy || !text.trim()} onClick={() => void send.run()}>
              <SendHorizontal size={18} />
            </button>
          </div>
          <span className="muted small">
            Sending pauses the AI for this lead.<span className="desk-only"> Ctrl+Enter (⌘+Enter on a Mac) sends.</span>
          </span>
        </div>
      )}

      <Card title="Details">
        <div className="tags" style={{ marginBottom: 12 }}>
          <CategoryTag category={lead.category} />
          <StatusTag status={lead.status} />
          {lead.demo && <Tag tone="plum">Demo</Tag>}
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

      {!lead.demo && (
        <Card title="Actions">
          <div className="stack">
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
      )}
    </div>
  );
}
