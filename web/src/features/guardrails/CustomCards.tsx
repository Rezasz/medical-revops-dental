import type { CustomGuardrailBody, CustomGuardrailView } from '@contracts';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { Button, Empty, Field, Notice, Select } from '../../ui';
import { customFooter, oneLine, RULE_MAX, textProblem, TITLE_MAX } from './model';

const NO_TEAM = '';

/** FD-168: a card of the practice's own, added or edited: a title, one rule, and a team to hand off to or none. */
function CustomForm({ start, teams, submit, onSave, onClose }: {
  start: CustomGuardrailBody;
  teams: { key: string; name: string }[];
  submit: string;
  onSave: (body: CustomGuardrailBody) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(start.title);
  const [rule, setRule] = useState(start.rule);
  // A team deleted since the card was saved is not an option, so the form starts at no team rather than a hidden one.
  const [team, setTeam] = useState(start.team_key !== null && teams.some((t) => t.key === start.team_key) ? start.team_key : NO_TEAM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleProblem = title === start.title ? null : textProblem(title, TITLE_MAX);
  const ruleProblem = rule === start.rule ? null : textProblem(rule, RULE_MAX);
  const blank = title.trim() === '' || rule.trim() === '';

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave({ title: title.trim(), rule: rule.trim(), team_key: team === NO_TEAM ? null : team });
      onClose();
    } catch (err) {
      setError(`Not saved: ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gr-edit">
      <Field label="Title" value={title} onChange={(v) => setTitle(oneLine(v))} error={titleProblem ?? undefined} disabled={busy} maxLength={TITLE_MAX} />
      <Field
        label="Rule"
        multiline
        rows={3}
        value={rule}
        onChange={(v) => setRule(oneLine(v))}
        error={ruleProblem ?? undefined}
        hint={`One sentence the assistant reads in every conversation, for example “Say the practice does not treat animals.” ${rule.trim().length}/${RULE_MAX}`}
        disabled={busy}
      />
      <Select
        label="When it applies, hand off to"
        value={team}
        onChange={setTeam}
        disabled={busy}
        options={[{ value: NO_TEAM, label: 'No one: a rule in the prompt' }, ...teams.map((t) => ({ value: t.key, label: t.name }))]}
      />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="gr-edit__actions">
        <Button small busy={busy} disabled={blank || titleProblem !== null || ruleProblem !== null} onClick={() => void save()}>
          {submit}
        </Button>
        <Button small variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** The practice's own cards (FD-168): prompt rules with no code check behind them. Anyone reads them; an admin edits. */
export function CustomCards({ custom, teams, max, admin, onAdd, onSave, onDelete }: {
  custom: CustomGuardrailView[];
  teams: { key: string; name: string }[];
  max: number;
  admin: boolean;
  onAdd: (body: CustomGuardrailBody) => Promise<void>;
  onSave: (id: string, body: CustomGuardrailBody) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  // 'new' while adding; a card's id while editing it.
  const [open, setOpen] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (id: string, title: string) => {
    if (!window.confirm(`Delete “${title}”? The assistant stops following it at once.`)) return;
    setDeleting(id);
    setError(null);
    try {
      await onDelete(id);
    } catch (err) {
      setError(`Not deleted: ${errorMessage(err)}`);
    } finally {
      setDeleting(null);
    }
  };

  return (
    <section className="gr-own" aria-label="Your own rules">
      <div className="gr-own__head">
        <h2 className="gr-checks__title">Your own rules</h2>
        {admin && open !== 'new' && custom.length < max && (
          <Button small variant="secondary" onClick={() => setOpen('new')}>
            Add a rule
          </Button>
        )}
      </div>
      <p className="gr-own__lead">Rules your practice adds. The assistant reads them with the cards above; no code check sits behind them.</p>
      {error && <Notice tone="error">{error}</Notice>}
      {open === 'new' && (
        <div className="card gr-card">
          <CustomForm start={{ title: '', rule: '', team_key: null }} teams={teams} submit="Add" onSave={onAdd} onClose={() => setOpen(null)} />
        </div>
      )}
      {custom.length === 0 && open !== 'new' ? (
        <Empty>{admin ? 'None yet. Add one for anything the cards above do not cover.' : 'None yet.'}</Empty>
      ) : (
        <ul className="gr-grid">
          {custom.map((c) => (
            <li key={c.id} className="card gr-card">
              {open === c.id ? (
                <CustomForm start={{ title: c.title, rule: c.rule, team_key: c.team_key }} teams={teams} submit="Save" onSave={(b) => onSave(c.id, b)} onClose={() => setOpen(null)} />
              ) : (
                <>
                  <div className="gr-card__top">
                    <span className="gr-card__eyebrow">{c.title}</span>
                  </div>
                  <h3 className="gr-card__rule">{c.rule}</h3>
                  {admin && (
                    <div className="gr-card__edit">
                      <Button small variant="ghost" aria-label={`Edit ${c.title}`} disabled={deleting !== null} onClick={() => setOpen(c.id)}>
                        Edit
                      </Button>
                      <Button small variant="ghost" aria-label={`Delete ${c.title}`} busy={deleting === c.id} disabled={deleting !== null} onClick={() => void remove(c.id, c.title)}>
                        Delete
                      </Button>
                    </div>
                  )}
                  <p className={`gr-card__footer ${c.team_key !== null && c.team === null ? 'gr-card__footer--missing' : ''}`}>{customFooter(c)}</p>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
