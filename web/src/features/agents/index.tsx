import { type Agent, type AgentInput, type AgentWithWa, type Category, type PinIssueResult } from '@contracts';
import { KeyRound, Pencil, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { fullTime } from '../../lib/format';
import { Avatar, Button, Card, CategoryTag, Chip, Empty, Field, Notice, Spinner, Tag, Toast, Toggle, typeIcon, useAction } from '../../ui';
import { choosable, useLeadTypes } from '../../lib/leadTypes';
import './agents.css';

/** Where the PIN went. The server never returns a PIN, only whether the WhatsApp send worked. */
function PinNotice({ result }: { result: PinIssueResult }) {
  if (result.ok) return <Notice tone="ok">PIN sent by WhatsApp. It signs the agent out everywhere else.</Notice>;
  if (result.error === 'whatsapp_not_linked') {
    return <Notice tone="warn">Link the business WhatsApp in Settings, then tap Send new PIN.</Notice>;
  }
  if (result.error === 'agent_not_found') return <Notice tone="error">Agent not found.</Notice>;
  return <Notice tone="error">The PIN could not be sent by WhatsApp. Try Send new PIN again.</Notice>;
}

type Editing = { kind: 'new' } | { kind: 'edit'; agent: AgentWithWa } | null;

export function AgentsPage() {
  const [agents, setAgents] = useState<AgentWithWa[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);

  const load = useCallback(async () => {
    try {
      setAgents(await api('GET /api/agents'));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (editing) {
    return (
      <AgentForm
        agent={editing.kind === 'edit' ? editing.agent : null}
        onDone={() => {
          setEditing(null);
          void load();
        }}
      />
    );
  }

  return (
    <div className="stack agents-list">
      {error && <Notice tone="error">{error}</Notice>}
      {!agents && !error && <Spinner />}
      {agents && agents.length === 0 && <Empty>No agents yet.</Empty>}
      {agents?.map((a) => (
        <AgentCard key={a.id} agent={a} onEdit={() => setEditing({ kind: 'edit', agent: a })} onChanged={load} />
      ))}
      <button type="button" className="fab" aria-label="Add agent" onClick={() => setEditing({ kind: 'new' })}>
        <Plus size={26} />
      </button>
    </div>
  );
}

const WA_LABEL = { unlinked: 'WhatsApp not linked', waiting_qr: 'WhatsApp waiting for scan', linked: 'WhatsApp linked', logged_out: 'WhatsApp logged out' } as const;

function AgentCard({ agent, onEdit, onChanged }: { agent: AgentWithWa; onEdit: () => void; onChanged: () => Promise<void> }) {
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [pin, setPin] = useState<PinIssueResult | null>(null);
  const name = `${agent.first_name} ${agent.last_name}`;
  const params = { id: String(agent.id) };
  const locked = agent.pin_locked_until && new Date(agent.pin_locked_until) > new Date() ? agent.pin_locked_until : null;

  const sendPin = useAction(async () => {
    setPin(null);
    setPin(await api('POST /api/agents/:id/pin', { params }));
    await onChanged();
  });
  const unlink = useAction(async () => {
    await api('POST /api/agents/:id/whatsapp/unlink', { params });
    setConfirmUnlink(false);
    await onChanged();
  });

  return (
    <Card className={`agent-card ${agent.active || agent.demo ? '' : 'agent-card--inactive'}`}>
      <div className="agent-card__top">
        <Avatar name={name} size={44} category={agent.categories[0] ?? null} />
        <div className="agent-card__who">
          <strong dir="auto">{name}</strong>
          <span className="muted small agent-card__contact">
            {agent.whatsapp}
            {agent.email ? ` · ${agent.email}` : ''}
          </span>
          <div className="tags">
            {agent.categories.map((c) => (
              <CategoryTag key={c} category={c} />
            ))}
            {/* A demo agent is read-only and never signs in: its PIN and WhatsApp states mean nothing. */}
            {agent.demo ? (
              <Tag tone="plum">Demo</Tag>
            ) : (
              <>
                {!agent.active && <Tag tone="orange">Inactive</Tag>}
                {agent.pin_void && <Tag tone="orange">PIN void</Tag>}
                {locked && <Tag tone="red">Locked until {fullTime(locked)}</Tag>}
                <Tag tone={agent.wa.status === 'linked' ? 'green' : 'orange'} title={agent.wa.linked_number ?? undefined}>
                  {WA_LABEL[agent.wa.status]}
                </Tag>
              </>
            )}
          </div>
        </div>
        {!agent.demo && <div className="agent-card__buttons">
          <button type="button" className="icon-btn" aria-label={`Edit ${name}`} title="Edit" onClick={onEdit}>
            <Pencil size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Send new PIN to ${agent.first_name}`}
            title="Send new PIN (signs the agent out everywhere)"
            disabled={sendPin.busy}
            onClick={() => void sendPin.run()}
          >
            <KeyRound size={18} />
          </button>
        </div>}
      </div>

      {pin?.ok && (
        <Toast onClose={() => setPin(null)}>
          New PIN sent to {agent.first_name} on WhatsApp. The old PIN no longer works.
        </Toast>
      )}
      {pin && !pin.ok && <PinNotice result={pin} />}
      {sendPin.error && <Notice tone="error">{sendPin.error}</Notice>}
      {unlink.error && <Notice tone="error">{unlink.error}</Notice>}

      {confirmUnlink ? (
        <Notice tone="warn">
          <div className="stack">
            <span>Unlink {agent.first_name}'s WhatsApp? Their chats stop being recorded.</span>
            <div className="btn-row">
              <Button variant="danger" busy={unlink.busy} onClick={() => void unlink.run()}>
                Yes, unlink
              </Button>
              <Button variant="ghost" onClick={() => setConfirmUnlink(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </Notice>
      ) : (
        agent.wa.status !== 'unlinked' && (
          <div className="btn-row">
            <Button small variant="ghost" onClick={() => setConfirmUnlink(true)}>
              Unlink WhatsApp
            </Button>
          </div>
        )
      )}
    </Card>
  );
}

interface FormState {
  first_name: string;
  last_name: string;
  email: string;
  whatsapp: string;
  categories: Category[];
  bitrix_user_id: string;
  bayut_agent_ref: string;
  pf_agent_ref: string;
  active: boolean;
}

const blankToNull = (s: string) => (s.trim() === '' ? null : s.trim());

function toInput(f: FormState): AgentInput {
  return {
    first_name: f.first_name.trim(),
    last_name: f.last_name.trim(),
    email: blankToNull(f.email),
    whatsapp: f.whatsapp.trim(),
    categories: f.categories,
    bitrix_user_id: blankToNull(f.bitrix_user_id),
    bayut_agent_ref: blankToNull(f.bayut_agent_ref),
    pf_agent_ref: blankToNull(f.pf_agent_ref),
    active: f.active,
  };
}

function AgentForm({ agent, onDone }: { agent: Agent | null; onDone: () => void }) {
  const [f, setF] = useState<FormState>({
    first_name: agent?.first_name ?? '',
    last_name: agent?.last_name ?? '',
    email: agent?.email ?? '',
    whatsapp: agent?.whatsapp ?? '',
    categories: agent?.categories ?? [],
    bitrix_user_id: agent?.bitrix_user_id ?? '',
    bayut_agent_ref: agent?.bayut_agent_ref ?? '',
    pf_agent_ref: agent?.pf_agent_ref ?? '',
    active: agent?.active ?? true,
  });
  const [created, setCreated] = useState<{ agent: Agent; pin: PinIssueResult } | null>(null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));
  const types = useLeadTypes();
  const toggleCategory = (c: Category) =>
    set(
      'categories',
      f.categories.includes(c) ? f.categories.filter((x) => x !== c) : types.map((t) => t.category).filter((x) => x === c || f.categories.includes(x)),
    );

  const save = useAction(async () => {
    if (agent) {
      await api('PATCH /api/agents/:id', { params: { id: String(agent.id) }, body: toInput(f) });
      onDone();
    } else {
      setCreated(await api('POST /api/agents', { body: toInput(f) }));
    }
  });

  const resend = useAction(async () => {
    if (!created) return;
    const pin = await api('POST /api/agents/:id/pin', { params: { id: String(created.agent.id) } });
    setCreated({ ...created, pin });
  });

  if (created) {
    return (
      <div className="stack">
        <Card title="Agent added">
          <div className="stack">
            <span dir="auto">
              {created.agent.first_name} {created.agent.last_name} can now sign in with their WhatsApp number and PIN.
            </span>
            <PinNotice result={created.pin} />
            {!created.pin.ok && (
              <div>
                <Button variant="secondary" busy={resend.busy} onClick={() => void resend.run()}>
                  Send new PIN
                </Button>
              </div>
            )}
            {resend.error && <Notice tone="error">{resend.error}</Notice>}
            <div>
              <Button onClick={onDone}>Done</Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  const valid = f.first_name.trim() && f.last_name.trim() && f.whatsapp.trim();
  return (
    <div className="stack">
      <Card title={agent ? 'Edit agent' : 'Add agent'}>
        <div className="stack">
          <div className="agent-form__pair">
            <Field label="First name" dir="auto" value={f.first_name} onChange={(v) => set('first_name', v)} autoComplete="off" />
            <Field label="Last name" dir="auto" value={f.last_name} onChange={(v) => set('last_name', v)} autoComplete="off" />
          </div>
          <Field label="Email" type="email" value={f.email} onChange={(v) => set('email', v)} autoComplete="off" />
          <Field
            label="WhatsApp"
            type="tel"
            inputMode="tel"
            value={f.whatsapp}
            onChange={(v) => set('whatsapp', v)}
            hint="With country code, e.g. +971501234567. The agent signs in with it."
            autoComplete="off"
          />
          <div className="field">
            <span className="field__label">Categories</span>
            <div className="tags">
              {choosable(types, f.categories).map(({ category: c, label }) => (
                <Chip key={c} icon={typeIcon(c)} selected={f.categories.includes(c)} onClick={() => toggleCategory(c)}>
                  {label}
                </Chip>
              ))}
            </div>
          </div>
          <Field label="Bitrix user id" value={f.bitrix_user_id} onChange={(v) => set('bitrix_user_id', v)} autoComplete="off" />
          <Field label="Bayut agent id" value={f.bayut_agent_ref} onChange={(v) => set('bayut_agent_ref', v)} autoComplete="off" />
          <Field label="Property Finder agent id" value={f.pf_agent_ref} onChange={(v) => set('pf_agent_ref', v)} autoComplete="off" />
          <Toggle checked={f.active} onChange={(v) => set('active', v)} label="Active" />
          {save.error && <Notice tone="error">{save.error}</Notice>}
          <div className="btn-row">
            <Button busy={save.busy} disabled={!valid} onClick={() => void save.run()}>
              {agent ? 'Save' : 'Add agent'}
            </Button>
            <Button variant="ghost" onClick={onDone}>
              Cancel
            </Button>
          </div>
          {!agent && <span className="muted small">A PIN is sent to the agent by WhatsApp from the business number.</span>}
        </div>
      </Card>
    </div>
  );
}
