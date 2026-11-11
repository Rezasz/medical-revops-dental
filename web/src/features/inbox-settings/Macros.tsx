import { MACRO_PLACEHOLDERS, PRIORITIES, type Macro, type MacroAction, type MacroInput, type MacroPlaceholder, type Priority } from '@contracts';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { Button, Card, Empty, Field, Notice, Select, Spinner, Tag, useAction } from '../../ui';
import { loadLabels, loadTeams, useLoad, writeErrorText, type Label, type TeamView } from './api';
import { actionWords, bodyPreview, insertAt, MACRO_LIMITS, macroProblem, macroSaveError, moveId } from './model';
import './macros.css';

const loadMacros = async (): Promise<Macro[]> => (await api('GET /api/macros')).macros;

/** A save's refusal in words: the macro codes first, then the page's usual ones. */
function saveErrorText(err: unknown): string {
  return (err instanceof ApiError ? macroSaveError(err.code) : null) ?? writeErrorText(err);
}

const PLACEHOLDER_TEXT: Record<MacroPlaceholder, string> = {
  first_name: "Patient's first name",
  practice_name: 'Practice name',
  practice_phone: 'Practice phone',
  human_name: 'Human contact',
  my_first_name: 'My first name',
};

type ActionType = MacroAction['type'];
const ACTION_TYPES: { value: ActionType; label: string }[] = [
  { value: 'add_label', label: 'Add a label' },
  { value: 'remove_label', label: 'Remove a label' },
  { value: 'set_team', label: 'Move to a team' },
  { value: 'assign_to_me', label: 'Assign to me' },
  { value: 'set_priority', label: 'Set the priority' },
  { value: 'add_note', label: 'Add a private note' },
  { value: 'resolve', label: 'Resolve' },
];
const PRIORITY_TEXT: Record<Priority, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' };

function blankAction(type: ActionType, labels: Label[]): MacroAction {
  switch (type) {
    case 'add_label':
    case 'remove_label':
      return { type, label: labels[0]?.key ?? '' };
    case 'set_team':
      return { type, team: null };
    case 'set_priority':
      return { type, priority: 'normal' };
    case 'add_note':
      return { type, body: '' };
    case 'assign_to_me':
    case 'resolve':
      return { type };
  }
}

/** Options for a key the admin picks; a key that no longer exists stays in the list, marked, so the macro can be read and fixed. */
function withCurrent(options: { value: string; label: string }[], current: string | null): { value: string; label: string }[] {
  if (current === null || current === '' || options.some((o) => o.value === current)) return options;
  return [...options, { value: current, label: `${current} (deleted)` }];
}

function ActionRow({
  index,
  action,
  count,
  labels,
  teams,
  onChange,
  onMove,
  onRemove,
}: {
  index: number;
  action: MacroAction;
  count: number;
  labels: Label[];
  teams: TeamView[];
  onChange: (a: MacroAction) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const n = index + 1;
  return (
    <li className="is-action">
      <div className="is-action__head">
        <Select label={`Action ${n}`} value={action.type} options={ACTION_TYPES} onChange={(t) => onChange(blankAction(t, labels))} />
        <div className="is-action__tools">
          <button type="button" className="icon-btn" aria-label={`Move action ${n} up`} disabled={index === 0} onClick={() => onMove(-1)}>
            <ChevronUp size={16} aria-hidden />
          </button>
          <button type="button" className="icon-btn" aria-label={`Move action ${n} down`} disabled={index === count - 1} onClick={() => onMove(1)}>
            <ChevronDown size={16} aria-hidden />
          </button>
          <button type="button" className="icon-btn" aria-label={`Remove action ${n}`} onClick={onRemove}>
            <Trash2 size={16} aria-hidden />
          </button>
        </div>
      </div>
      {(action.type === 'add_label' || action.type === 'remove_label') && (
        <Select
          label={`Label for action ${n}`}
          value={action.label}
          options={withCurrent([{ value: '', label: 'Pick a label' }, ...labels.map((l) => ({ value: l.key, label: l.name }))], action.label)}
          onChange={(label) => onChange({ type: action.type, label })}
        />
      )}
      {action.type === 'set_team' && (
        <Select
          label={`Team for action ${n}`}
          value={action.team ?? ''}
          options={withCurrent([{ value: '', label: 'No team' }, ...teams.map((t) => ({ value: t.key, label: t.name }))], action.team)}
          onChange={(team) => onChange({ type: 'set_team', team: team === '' ? null : team })}
        />
      )}
      {action.type === 'set_priority' && (
        <Select label={`Priority for action ${n}`} value={action.priority} options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_TEXT[p] }))} onChange={(priority) => onChange({ type: 'set_priority', priority })} />
      )}
      {action.type === 'add_note' && (
        <Field label={`Note for action ${n}`} multiline rows={2} value={action.body} maxLength={MACRO_LIMITS.note} onChange={(body) => onChange({ type: 'add_note', body })} />
      )}
    </li>
  );
}

function MacroEditor({ macro, labels, teams, onSaved, onCancel }: { macro: Macro | null; labels: Label[]; teams: TeamView[]; onSaved: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(macro?.title ?? '');
  const [body, setBody] = useState(macro?.body ?? '');
  const [actions, setActions] = useState<MacroAction[]>(macro?.actions ?? []);
  const field = useRef<HTMLTextAreaElement>(null);
  // Where the caret goes once the text that holds the inserted placeholder has rendered.
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current === null || !field.current) return;
    field.current.focus();
    field.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [body]);

  const draft: MacroInput = { title: title.trim(), body, actions };
  const problem = macroProblem(draft);
  const save = useAction(async () => {
    try {
      if (macro) await api('PUT /api/macros/:id', { params: { id: String(macro.id) }, body: draft });
      else await api('POST /api/macros', { body: draft });
    } catch (err) {
      throw new Error(saveErrorText(err));
    }
    onSaved();
  });

  const insert = (key: MacroPlaceholder) => {
    const el = field.current;
    const at = insertAt(body, el?.selectionStart ?? body.length, el?.selectionEnd ?? body.length, `{${key}}`);
    caret.current = at.caret;
    setBody(at.text);
  };
  const setAction = (i: number, a: MacroAction) => setActions((prev) => prev.map((x, j) => (j === i ? a : x)));
  const moveAction = (i: number, by: -1 | 1) =>
    setActions((prev) => {
      const next = [...prev];
      const [item] = next.splice(i, 1);
      next.splice(i + by, 0, item!);
      return next;
    });

  return (
    <Card title={<h3>{macro ? `Edit ${macro.title}` : 'Add macro'}</h3>}>
      <div className="is-form is-form--stack">
        <Field label="Title" value={title} maxLength={MACRO_LIMITS.title} onChange={setTitle} />
        <div className="field">
          <label className="field__label" htmlFor="macro-body">
            Reply
          </label>
          <textarea
            id="macro-body"
            ref={field}
            className="textarea"
            rows={5}
            value={body}
            maxLength={MACRO_LIMITS.body}
            placeholder="Optional. It goes into the composer for the person to read and send. A macro never sends anything."
            onChange={(e) => setBody(e.target.value)}
          />
          <span className="field__hint">
            {body.length} / {MACRO_LIMITS.body.toLocaleString('en-US')}
          </span>
        </div>
        <div className="is-macro-chips" role="group" aria-label="Insert a placeholder">
          {MACRO_PLACEHOLDERS.map((p) => (
            <button key={p} type="button" className="chip" title={`{${p}}`} aria-label={`Insert ${PLACEHOLDER_TEXT[p]} placeholder`} onClick={() => insert(p)}>
              <Plus size={14} aria-hidden />
              {PLACEHOLDER_TEXT[p]}
            </button>
          ))}
        </div>
        <div className="stack">
          <h4 className="is-subhead">Actions, run in this order</h4>
          {actions.length === 0 && <p className="muted small">None. The macro only fills the reply.</p>}
          {actions.length > 0 && (
            <ol className="is-actions">
              {actions.map((a, i) => (
                <ActionRow key={i} index={i} action={a} count={actions.length} labels={labels} teams={teams} onChange={(next) => setAction(i, next)} onMove={(by) => moveAction(i, by)} onRemove={() => setActions((prev) => prev.filter((_, j) => j !== i))} />
              ))}
            </ol>
          )}
          <div className="btn-row">
            <Button small variant="secondary" disabled={actions.length >= MACRO_LIMITS.actions} onClick={() => setActions((prev) => [...prev, blankAction('add_note', labels)])}>
              Add action
            </Button>
          </div>
        </div>
      </div>
      {problem && title.trim() !== '' && <p className="field__error">{problem}</p>}
      {save.error && <Notice tone="error">{save.error}</Notice>}
      <div className="btn-row">
        <Button busy={save.busy} disabled={problem !== null} onClick={() => void save.run()}>
          Save macro
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Card>
  );
}

function MacroRow({ macro, index, count, names, busy, onMove, onEdit, onDeleted }: {
  macro: Macro;
  index: number;
  count: number;
  names: { labels: Record<string, string>; teams: Record<string, string> };
  busy: boolean;
  onMove: (by: -1 | 1) => void;
  onEdit: () => void;
  onDeleted: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const remove = useAction(async () => {
    try {
      await api('DELETE /api/macros/:id', { params: { id: String(macro.id) } });
    } catch (err) {
      throw new Error(saveErrorText(err));
    }
    onDeleted();
  });
  const words = actionWords(macro.actions, names);
  return (
    <li className="is-macro">
      <div className="is-macro__main">
        <div className="is-macro__text">
          <strong>{macro.title}</strong>
          {macro.body !== '' && <p className="is-macro__preview">{bodyPreview(macro.body)}</p>}
          {words !== '' && <p className="is-macro__actions muted small">{words}</p>}
        </div>
        {!confirm && (
          <div className="is-macro__tools">
            <button type="button" className="icon-btn" aria-label={`Move ${macro.title} up`} disabled={busy || index === 0} onClick={() => onMove(-1)}>
              <ChevronUp size={16} aria-hidden />
            </button>
            <button type="button" className="icon-btn" aria-label={`Move ${macro.title} down`} disabled={busy || index === count - 1} onClick={() => onMove(1)}>
              <ChevronDown size={16} aria-hidden />
            </button>
            <Button small variant="secondary" onClick={onEdit}>
              Edit
            </Button>
            <Button small variant="ghost" onClick={() => setConfirm(true)}>
              Delete
            </Button>
          </div>
        )}
      </div>
      {confirm && (
        <div className="stack">
          <Notice tone="warn">Delete “{macro.title}”? Nobody can apply it any more.</Notice>
          {remove.error && <Notice tone="error">{remove.error}</Notice>}
          <div className="btn-row">
            <Button small variant="danger" busy={remove.busy} onClick={() => void remove.run()}>
              Delete macro
            </Button>
            <Button small variant="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Settings → Inbox settings → Macros: a title, an optional canned reply and up to five actions each. Applying one never sends. */
export function MacrosSection() {
  const macros = useLoad(loadMacros, []);
  const labels = useLoad(loadLabels, []);
  const teams = useLoad(loadTeams, []);
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const move = useAction(async (id: number, by: -1 | 1) => {
    const ids = (macros.data ?? []).map((m) => m.id);
    try {
      await api('PUT /api/macros/order', { body: { ids: moveId(ids, id, by) } });
    } catch (err) {
      macros.reload();
      throw new Error(saveErrorText(err));
    }
    macros.reload();
  });
  const names = {
    labels: Object.fromEntries((labels.data ?? []).map((l) => [l.key, l.name])),
    teams: Object.fromEntries((teams.data ?? []).map((t) => [t.key, t.name])),
  };
  const list = macros.data ?? [];
  const lookupsReady = labels.data !== null && teams.data !== null;
  const done = () => {
    setEditing(null);
    macros.reload();
  };
  return (
    <div className="stack">
      <p className="muted">
        A macro fills the reply box and runs its actions in one go, from the Macros button in the inbox. It never sends: the person reads the reply and sends it.
      </p>
      {macros.error && <Notice tone="error">{macros.error}</Notice>}
      {labels.error && <Notice tone="error">{labels.error}</Notice>}
      {teams.error && <Notice tone="error">{teams.error}</Notice>}
      {move.error && <Notice tone="error">{move.error}</Notice>}
      {!macros.data && !macros.error && <Spinner />}
      {macros.data && list.length === 0 && <Empty>No macros yet.</Empty>}
      {list.length > 0 && (
        <Card>
          <ul className="is-macros" aria-label="Macros">
            {list.map((m, i) =>
              editing === m.id && lookupsReady ? (
                <li key={m.id} className="is-macro">
                  <MacroEditor macro={m} labels={labels.data ?? []} teams={teams.data ?? []} onSaved={done} onCancel={() => setEditing(null)} />
                </li>
              ) : (
                <MacroRow key={`${m.id}:${m.position}:${m.title}`} macro={m} index={i} count={list.length} names={names} busy={move.busy} onMove={(by) => void move.run(m.id, by)} onEdit={() => setEditing(m.id)} onDeleted={macros.reload} />
              ),
            )}
          </ul>
        </Card>
      )}
      {editing === 'new' && lookupsReady && <MacroEditor macro={null} labels={labels.data ?? []} teams={teams.data ?? []} onSaved={done} onCancel={() => setEditing(null)} />}
      {editing === null && (
        <div className="btn-row">
          <Button disabled={!lookupsReady || list.length >= MACRO_LIMITS.macros} onClick={() => setEditing('new')}>
            Add macro
          </Button>
          {list.length >= MACRO_LIMITS.macros && <Tag tone="muted">{MACRO_LIMITS.macros} macros: the most there can be</Tag>}
        </div>
      )}
    </div>
  );
}
