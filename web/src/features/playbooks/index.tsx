import { CATEGORIES, CATEGORY_LABELS, type Category, type Playbook, type PlaybookInput } from '@contracts';
import { Sparkles } from 'lucide-react';
import { useEffect, useMemo, useReducer, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Button, CATEGORY_ICONS, Card, Field, Notice, SectionLabel, Spinner, Toggle, useAction } from '../../ui';
import { duplicateKeys, fieldsReducer, rowsFromFields, rowsToFields } from './fields';
import './playbooks.css';
import { TestChat } from './TestChat';

export function PlaybooksPage() {
  const [playbooks, setPlaybooks] = useState<Playbook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<Category>('offplan');

  useEffect(() => {
    api('GET /api/playbooks').then(setPlaybooks, (err) => setError(errorMessage(err)));
  }, []);

  return (
    <div className="stack">
      <div className="cat-cards" role="group" aria-label="Category">
        {CATEGORIES.map((c) => {
          const Icon = CATEGORY_ICONS[c];
          return (
            <button key={c} type="button" aria-pressed={c === category} onClick={() => setCategory(c)}>
              <Icon size={22} aria-hidden />
              {CATEGORY_LABELS[c]}
            </button>
          );
        })}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!playbooks && !error && <Spinner />}
      {/* All tabs stay mounted so unsaved edits survive switching between them. */}
      {playbooks?.map((p) => (
        <div key={p.category} className="stack" hidden={p.category !== category}>
          <PlaybookEditor
            playbook={p}
            onSaved={(saved) => setPlaybooks((all) => all?.map((x) => (x.category === saved.category ? saved : x)) ?? null)}
          />
        </div>
      ))}
    </div>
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
  const [texts, setTexts] = useState({
    opening_message: playbook.opening_message,
    handover_message_to_lead: playbook.handover_message_to_lead,
    agent_message_template: playbook.agent_message_template,
  });
  const [rows, dispatch] = useReducer(fieldsReducer, playbook.fields, rowsFromFields);

  const draft: PlaybookInput = useMemo(
    () => ({ system_prompt: prompt, fields: rowsToFields(rows), ...texts }),
    [prompt, rows, texts],
  );
  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify({
      system_prompt: saved.system_prompt,
      fields: saved.fields,
      opening_message: saved.opening_message,
      handover_message_to_lead: saved.handover_message_to_lead,
      agent_message_template: saved.agent_message_template,
    }),
    [draft, saved],
  );

  const dups = duplicateKeys(rows);
  const problem = rows.some((r) => !r.label.trim() || !r.key.trim())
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
