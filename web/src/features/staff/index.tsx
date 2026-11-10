import { type Category, type PinIssueResult, type StaffInput, type StaffMember, type StaffRole } from '@contracts';
import { KeyRound, Pencil, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { fullTime } from '../../lib/format';
import { Avatar, Button, Card, CategoryTag, Chip, Empty, Field, Notice, Select, Spinner, Tag, Toast, Toggle, typeIcon, useAction } from '../../ui';
import { choosable, useLeadTypes } from '../../lib/leadTypes';
import './staff.css';

/** Where the PIN went. The server never returns a PIN, only whether the WhatsApp send worked. */
function PinNotice({ result }: { result: PinIssueResult }) {
  if (result.ok) return <Notice tone="ok">PIN sent by WhatsApp. It signs them out everywhere else.</Notice>;
  if (result.error === 'whatsapp_not_linked') {
    return <Notice tone="warn">Link the business WhatsApp in Settings, then tap Send new PIN.</Notice>;
  }
  if (result.error === 'agent_not_found') return <Notice tone="error">Team member not found.</Notice>;
  return <Notice tone="error">The PIN could not be sent by WhatsApp. Try Send new PIN again.</Notice>;
}

type Editing = { kind: 'new' } | { kind: 'edit'; agent: StaffMember } | null;

const ROLE_OPTIONS: { value: StaffRole; label: string }[] = [
  { value: 'staff', label: 'Staff' },
  { value: 'admin', label: 'Admin' },
];

/** The Team page: staff of both roles. The break-glass owner has no staff row, so never appears here. */
export function StaffPage() {
  const [agents, setAgents] = useState<StaffMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);

  const load = useCallback(async () => {
    try {
      setAgents(await api('GET /api/staff'));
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
      {agents && agents.length === 0 && <Empty>No team members yet.</Empty>}
      {agents?.map((a) => (
        <AgentCard key={a.id} agent={a} onEdit={() => setEditing({ kind: 'edit', agent: a })} onChanged={load} />
      ))}
      <button type="button" className="fab" aria-label="Add team member" onClick={() => setEditing({ kind: 'new' })}>
        <Plus size={26} />
      </button>
    </div>
  );
}

function AgentCard({ agent, onEdit, onChanged }: { agent: StaffMember; onEdit: () => void; onChanged: () => Promise<void> }) {
  const [pin, setPin] = useState<PinIssueResult | null>(null);
  const name = `${agent.first_name} ${agent.last_name}`.trim();
  const params = { id: String(agent.id) };
  const locked = agent.pin_locked_until && new Date(agent.pin_locked_until) > new Date() ? agent.pin_locked_until : null;

  const sendPin = useAction(async () => {
    setPin(null);
    setPin(await api('POST /api/staff/:id/pin', { params }));
    await onChanged();
  });

  return (
    <Card className={`agent-card ${agent.active || agent.demo ? '' : 'agent-card--inactive'}`}>
      <div className="agent-card__top">
        <Avatar name={name} size={44} category={agent.categories[0] ?? null} />
        <div className="agent-card__who">
          <strong dir="auto">{name}</strong>
          {agent.title && <span className="muted small">{agent.title}</span>}
          <span className="muted small agent-card__contact">
            {agent.whatsapp}
            {agent.email ? ` · ${agent.email}` : ''}
          </span>
          <div className="tags">
            {agent.role === 'admin' && <Tag tone="plum">Admin</Tag>}
            {agent.categories.map((c) => (
              <CategoryTag key={c} category={c} />
            ))}
            {/* A demo agent is read-only and never signs in: its PIN state means nothing. */}
            {agent.demo ? (
              <Tag tone="plum">Demo</Tag>
            ) : (
              <>
                {!agent.active && <Tag tone="orange">Inactive</Tag>}
                {agent.pin_void && <Tag tone="orange">PIN void</Tag>}
                {locked && <Tag tone="red">Locked until {fullTime(locked)}</Tag>}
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
            title="Send new PIN (signs them out everywhere)"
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
    </Card>
  );
}

interface FormState {
  first_name: string;
  last_name: string;
  email: string;
  whatsapp: string;
  categories: Category[];
  active: boolean;
  role: StaffRole;
  title: string;
}

const blankToNull = (s: string) => (s.trim() === '' ? null : s.trim());

function toInput(f: FormState): StaffInput {
  return {
    first_name: f.first_name.trim(),
    last_name: f.last_name.trim(),
    email: f.email.trim(),
    whatsapp: f.whatsapp.trim(),
    categories: f.categories,
    active: f.active,
    role: f.role,
    title: blankToNull(f.title),
  };
}

function AgentForm({ agent, onDone }: { agent: StaffMember | null; onDone: () => void }) {
  const [f, setF] = useState<FormState>({
    first_name: agent?.first_name ?? '',
    last_name: agent?.last_name ?? '',
    email: agent?.email ?? '',
    whatsapp: agent?.whatsapp ?? '',
    categories: agent?.categories ?? [],
    active: agent?.active ?? true,
    role: agent?.role ?? 'staff',
    title: agent?.title ?? '',
  });
  const [created, setCreated] = useState<{ member: StaffMember; pin: PinIssueResult } | null>(null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));
  const types = useLeadTypes();
  const toggleCategory = (c: Category) =>
    set(
      'categories',
      f.categories.includes(c) ? f.categories.filter((x) => x !== c) : types.map((t) => t.category).filter((x) => x === c || f.categories.includes(x)),
    );

  const save = useAction(async () => {
    if (agent) {
      await api('PATCH /api/staff/:id', { params: { id: String(agent.id) }, body: toInput(f) });
      onDone();
    } else {
      setCreated(await api('POST /api/staff', { body: toInput(f) }));
    }
  });

  const resend = useAction(async () => {
    if (!created) return;
    const pin = await api('POST /api/staff/:id/pin', { params: { id: String(created.member.id) } });
    setCreated({ ...created, pin });
  });

  if (created) {
    return (
      <div className="stack">
        <Card title="Team member added">
          <div className="stack">
            <span dir="auto">
              {`${created.member.first_name} ${created.member.last_name}`.trim()} can now sign in with their WhatsApp number and PIN.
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

  const valid = f.first_name.trim() && f.email.trim() && f.whatsapp.trim();
  return (
    <div className="stack">
      <Card title={agent ? 'Edit team member' : 'Add team member'}>
        <div className="stack">
          <div className="agent-form__pair">
            <Field label="First name" dir="auto" value={f.first_name} onChange={(v) => set('first_name', v)} autoComplete="off" />
            <Field label="Last name" dir="auto" value={f.last_name} onChange={(v) => set('last_name', v)} autoComplete="off" />
          </div>
          <Field label="Title" dir="auto" value={f.title} onChange={(v) => set('title', v)} hint="e.g. Office manager" autoComplete="off" />
          <Field label="Email" type="email" value={f.email} onChange={(v) => set('email', v)} autoComplete="off" />
          <Field
            label="WhatsApp"
            type="tel"
            inputMode="tel"
            value={f.whatsapp}
            onChange={(v) => set('whatsapp', v)}
            hint="With country code, e.g. +16025550123. They sign in with it."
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
          <Select label="Role" value={f.role} onChange={(v) => set('role', v)} options={ROLE_OPTIONS} />
          <Toggle checked={f.active} onChange={(v) => set('active', v)} label="Active" />
          {save.error && <Notice tone="error">{save.error}</Notice>}
          <div className="btn-row">
            <Button busy={save.busy} disabled={!valid} onClick={() => void save.run()}>
              {agent ? 'Save' : 'Add team member'}
            </Button>
            <Button variant="ghost" onClick={onDone}>
              Cancel
            </Button>
          </div>
          {!agent && <span className="muted small">A PIN is sent to them by WhatsApp from the business number.</span>}
          {agent && f.role !== agent.role && (
            <span className="muted small">Changing the role signs them out everywhere.</span>
          )}
        </div>
      </Card>
    </div>
  );
}
