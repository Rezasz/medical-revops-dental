import type { Category, Playbook, PlaybookInput } from '@contracts';
import { Plus, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useReducer, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { setLeadTypes } from '../../lib/leadTypes';
import { Button, Card, Field, Notice, SectionLabel, Segmented, Spinner, Toggle, typeIcon, useAction } from '../../ui';
import { duplicateKeys, fieldsReducer, rowsFromFields, rowsToFields } from './fields';
import { FlowDiagram } from './FlowDiagram';
import './playbooks.css';
import { TestChat } from './TestChat';

export function PlaybooksPage() {
  const [playbooks, setPlaybooks] = useState<Playbook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<Category | typeof NEW>('offplan');

  useEffect(() => {
    api('GET /api/playbooks').then(setPlaybooks, (err) => setError(errorMessage(err)));
  }, []);

  // Every other screen names types from the shared list, so it follows each change made here.
  const update = (next: Playbook[]) => {
    setPlaybooks(next);
    setLeadTypes(next.map(({ category, label, active, built_in }) => ({ category, label, active, built_in })));
  };

  return (
    <div className="stack">
      <div className="cat-cards" role="group" aria-label="Lead type">
        {playbooks?.map((p) => {
          const Icon = typeIcon(p.category);
          return (
            <button
              key={p.category}
              type="button"
              className={p.active ? undefined : 'cat-cards__retired'}
              aria-pressed={p.category === category}
              onClick={() => setCategory(p.category)}
            >
              <Icon size={22} aria-hidden />
              {p.label}
              {!p.active && <span className="cat-cards__note">Retired</span>}
            </button>
          );
        })}
        {playbooks && (
          <button type="button" aria-pressed={category === NEW} onClick={() => setCategory(NEW)}>
            <Plus size={22} aria-hidden />
            New type
          </button>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!playbooks && !error && <Spinner />}
      {category === NEW && playbooks && (
        <NewTypeCard
          onCreated={(made) => {
            update([...playbooks, made]);
            setCategory(made.category);
          }}
        />
      )}
      {/* All tabs stay mounted so unsaved edits survive switching between them. */}
      {playbooks?.map((p) => (
        <div key={p.category} className="stack" hidden={p.category !== category}>
          <PlaybookEditor
            playbook={p}
            onSaved={(saved) => update(playbooks.map((x) => (x.category === saved.category ? saved : x)))}
          />
        </div>
      ))}
    </div>
  );
}

const NEW = '__new__';

/** Name and when to use it; the server adds a starter playbook the admin then edits. */
function NewTypeCard({ onCreated }: { onCreated: (p: Playbook) => void }) {
  const [label, setLabel] = useState('');
  const [whenToUse, setWhenToUse] = useState('');
  const create = useAction(async () => {
    onCreated(await api('POST /api/playbooks', { body: { label: label.trim(), when_to_use: whenToUse.trim() } }));
  });
  return (
    <Card title="New lead type">
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>
          The AI sorts leads into it, agents can be given it, and the Leads filters and Reports show it. It starts with a
          simple playbook you can edit straight after.
        </p>
        <Field label="Name" dir="auto" value={label} onChange={setLabel} maxLength={40} hint="For example Commercial or Holiday homes" />
        <Field
          label="When should the AI choose it?"
          dir="auto"
          multiline
          rows={2}
          value={whenToUse}
          onChange={setWhenToUse}
          maxLength={300}
          hint="One line, for example: Renting or buying offices, shops or warehouses."
        />
        <div>
          <Button variant="gold" busy={create.busy} disabled={!label.trim() || !whenToUse.trim()} onClick={() => void create.run()}>
            Create
          </Button>
        </div>
        {create.error && <Notice tone="error">{create.error}</Notice>}
      </div>
    </Card>
  );
}

const TEXT_FIELDS = [
  { key: 'opening_message', label: 'Opening message', hint: 'Placeholders: {lead_name} {listing_ref}', rows: 4 },
  { key: 'handover_message_to_lead', label: 'Handover message to the lead', hint: 'Placeholders: {agent_first_name} {lead_name}', rows: 3 },
  {
    key: 'agent_message_template',
    label: 'Message to the agent',
    hint: 'Placeholders: {lead_name} {lead_phone} {category} {summary} {listing_ref} {source} {wa_link} {app_link}',
    rows: 8,
  },
] as const;

function PlaybookEditor({ playbook, onSaved }: { playbook: Playbook; onSaved: (p: Playbook) => void }) {
  const [saved, setSaved] = useState(playbook);
  const [prompt, setPrompt] = useState(playbook.system_prompt);
  const [type, setType] = useState({ label: playbook.label, when_to_use: playbook.when_to_use, active: playbook.active });
  const [texts, setTexts] = useState({
    opening_message: playbook.opening_message,
    handover_message_to_lead: playbook.handover_message_to_lead,
    agent_message_template: playbook.agent_message_template,
  });
  const [rows, dispatch] = useReducer(fieldsReducer, playbook.fields, rowsFromFields);
  const [view, setView] = useState<'edit' | 'flow'>('edit');

  const draft: PlaybookInput = useMemo(
    () => ({ ...type, system_prompt: prompt, fields: rowsToFields(rows), ...texts }),
    [type, prompt, rows, texts],
  );
  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify({
      label: saved.label,
      when_to_use: saved.when_to_use,
      active: saved.active,
      system_prompt: saved.system_prompt,
      fields: saved.fields,
      opening_message: saved.opening_message,
      handover_message_to_lead: saved.handover_message_to_lead,
      agent_message_template: saved.agent_message_template,
    }),
    [draft, saved],
  );

  const dups = duplicateKeys(rows);
  const problem = !type.label.trim() || !type.when_to_use.trim()
    ? 'The type needs a name and a line on when to use it.'
    : rows.some((r) => !r.label.trim() || !r.key.trim())
    ? 'Every field needs a label and a key.'
    : dups.size > 0
      ? `Duplicate keys: ${[...dups].join(', ')}`
      : !prompt.trim()
        ? 'The system prompt cannot be empty.'
        : null;

  const [justSaved, setJustSaved] = useState(false);
  const save = useAction(async () => {
    setJustSaved(false);
    const next = await api('PUT /api/playbooks/:category', { params: { category: playbook.category }, body: draft });
    setSaved(next);
    onSaved(next);
    setJustSaved(true);
  });

  const goToTestChat = () => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(`testchat-${playbook.category}`)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <div className="playbook-layout">
      <div className="stack">
        <Segmented
          label="View"
          value={view}
          onChange={setView}
          options={[{ value: 'edit', label: 'Editor' }, { value: 'flow', label: 'Flow' }]}
        />
        {/* Drawn from the draft, so unsaved edits show at once. */}
        {view === 'flow' && (
          <Card title={`${type.label || 'Unnamed'} · lead flow`}>
            <FlowDiagram playbook={draft} />
          </Card>
        )}
        <div className="stack" hidden={view !== 'edit'}>
          <SectionLabel>Lead type</SectionLabel>
          <Card>
            <div className="stack">
              <Field
                label="Name"
                dir="auto"
                maxLength={40}
                value={type.label}
                onChange={(label) => { setType((t) => ({ ...t, label })); setJustSaved(false); }}
              />
              <Field
                label="When should the AI choose it?"
                dir="auto"
                multiline
                rows={2}
                maxLength={300}
                value={type.when_to_use}
                onChange={(when_to_use) => { setType((t) => ({ ...t, when_to_use })); setJustSaved(false); }}
              />
              <Toggle
                checked={type.active}
                disabled={playbook.built_in}
                onChange={(active) => { setType((t) => ({ ...t, active })); setJustSaved(false); }}
                label={playbook.built_in ? 'Active · built-in types are always on' : 'Active · offered to the AI and for new agents and filters'}
              />
              {!type.active && <p className="muted small" style={{ margin: 0 }}>Retired: its leads keep it, but the AI no longer picks it.</p>}
            </div>
          </Card>
  
          <SectionLabel>Instructions for the AI</SectionLabel>
          <Field
            label="System prompt"
            hideLabel
            multiline
            rows={12}
            dir="auto"
            value={prompt}
            onChange={(v) => { setPrompt(v); setJustSaved(false); }}
          />
  
          <SectionLabel>Ask before handover · {rows.length} fields</SectionLabel>
          <div className="stack">
            {rows.length === 0 && <p className="muted" style={{ margin: 0 }}>No fields yet.</p>}
            {rows.map((r, i) => {
              const dup = dups.has(r.key.trim());
              return (
                <Card key={i} className="field-row">
                  <div className="field-row__inputs">
                    <Field label="Label" dir="auto" value={r.label} onChange={(label) => dispatch({ type: 'rename', index: i, label })} />
                    <Field
                      label="Key"
                      value={r.key}
                      error={dup ? 'Duplicate key' : null}
                      onChange={(key) => dispatch({ type: 'setKey', index: i, key })}
                      autoComplete="off"
                    />
                  </div>
                  <div className="row">
                    <Toggle checked={r.required} onChange={() => dispatch({ type: 'toggleRequired', index: i })} label="Required" />
                    <span className="spacer" />
                    <Button small variant="ghost" onClick={() => dispatch({ type: 'remove', index: i })}>
                      Remove
                    </Button>
                  </div>
                </Card>
              );
            })}
            <div>
              <Button variant="secondary" small onClick={() => dispatch({ type: 'add' })}>
                Add field
              </Button>
            </div>
          </div>
  
          <SectionLabel>Messages</SectionLabel>
          <Card>
            <div className="stack">
              {TEXT_FIELDS.map((f) => (
                <Field
                  key={f.key}
                  label={f.label}
                  hint={f.hint}
                  multiline
                  rows={f.rows}
                  dir="auto"
                  value={texts[f.key]}
                  onChange={(v) => { setTexts((t) => ({ ...t, [f.key]: v })); setJustSaved(false); }}
                />
              ))}
            </div>
          </Card>
        </div>

        <div className="save-bar">
          <span className={dirty ? 'unsaved' : 'muted small'}>{dirty ? 'Unsaved changes' : justSaved ? 'Saved' : 'No changes'}</span>
          <div className="save-bar__buttons">
            <Button variant="secondary" className="phone-only" onClick={goToTestChat}>
              <Sparkles size={16} aria-hidden />
              Test chat
            </Button>
            <Button variant="gold" busy={save.busy} disabled={!dirty || problem !== null} onClick={() => void save.run()}>
              Save
            </Button>
          </div>
        </div>
        {problem && dirty && <Notice tone="warn">{problem}</Notice>}
        {save.error && <Notice tone="error">{save.error}</Notice>}
      </div>

      {/* Below the editor on the phone; beside it, and always in view, on the desktop. */}
      <div id={`testchat-${playbook.category}`} className="testchat-anchor playbook-layout__test">
        <TestChat category={playbook.category} playbook={draft} />
      </div>
    </div>
  );
}
