import type { ActionInfo, Scenario, ScenarioListItem } from '@contracts';
import { MoreHorizontal, Plus, X } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { navigate } from '../../app/router';
import { ApiError, errorMessage } from '../../lib/api';
import { Button, Field, Notice, Segmented, Select, Tag, Toggle } from '../../ui';
import { createScenario, deleteScenario, updateScenario } from './api';
import { ScenarioDiagram, type DiagramContext } from './ScenarioDiagram';
import { StepsField } from './StepsField';
import {
  BLANK_SCENARIO,
  CHANNEL_LABELS,
  channelsLine,
  COMPLETING_ACTIONS,
  HOLDING_LABELS,
  keyFromTitle,
  mentionsIn,
  POLICY_CHOICES,
  PRIORITY_LABELS,
  scenarioErrors,
  serverErrors,
  stepLines,
  type ChannelKey,
  type HoldingKey,
  type PriorityKey,
} from './model';

export interface EditorContext extends DiagramContext {
  /** every scenario's key, for the new key's uniqueness */
  keys: string[];
}

type Tab = 'details' | 'diagram';
type Errors = Partial<Record<keyof Scenario, string>>;

const toScenario = (s: ScenarioListItem): Scenario => ({
  key: s.key,
  title: s.title,
  when_applies: s.when_applies,
  steps: s.steps,
  policy: s.policy,
  team_key: s.team_key,
  priority: s.priority,
  holding: s.holding,
  completes_with: s.completes_with,
  channels: s.channels,
  openers: s.openers,
  enabled: s.enabled,
});

/** What is sent: trimmed, with no empty opener, and no holding message unless a person takes over. */
const toBody = (f: Scenario): Scenario => ({
  ...f,
  title: f.title.trim(),
  when_applies: f.when_applies.trim(),
  openers: f.openers.map((o) => o.trim()).filter((o) => o !== ''),
  holding: f.policy === 'human' ? f.holding : null,
});

const Chip = ({ name, known = true }: { name: string; known?: boolean }) => (
  <code className={`sc-chip${known ? '' : ' sc-chip--bad'}`} title={known ? undefined : 'Not an action the assistant has'}>
    @{name}
  </code>
);

/**
 * One scenario beside the list: its Details (read view, or for an admin on a computer the editor) and its Diagram. With
 * `scenario` null the editor starts a new one. The diagram follows the form while it is being edited.
 */
export function ScenarioEditor({
  scenario,
  ctx,
  canEdit,
  onSaved,
  onDeleted,
  onCancelNew,
}: {
  scenario: ScenarioListItem | null;
  ctx: EditorContext;
  canEdit: boolean;
  onSaved: (s: ScenarioListItem, created: boolean) => void;
  onDeleted: (key: string) => void;
  onCancelNew: () => void;
}) {
  const isNew = scenario === null;
  const [tab, setTab] = useState<Tab>('details');
  const [editing, setEditing] = useState(isNew);
  const [form, setForm] = useState<Scenario>(scenario ? toScenario(scenario) : BLANK_SCENARIO);
  const [keyTouched, setKeyTouched] = useState(false);
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState<{ fields: Errors; general: string | null }>({ fields: {}, general: null });
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const actionNames = useMemo(() => ctx.actions.map((a) => a.name), [ctx.actions]);
  const teamKeys = ctx.teams.map((t) => t.key);
  const clientErrors = scenarioErrors(form, { actions: ctx.actions, teams: teamKeys, isNew, keys: ctx.keys });
  // A refusal shows until the person changes anything; client checks show once they have tried to save.
  const errors: Errors = { ...(tried ? clientErrors : {}), ...refused.fields };

  const set = (patch: Partial<Scenario>) => {
    setForm((f) => ({ ...f, ...patch }));
    setRefused({ fields: {}, general: null });
    setProblem(null);
  };

  const startEditing = () => {
    if (!scenario) return;
    setForm(toScenario(scenario));
    setTried(false);
    setRefused({ fields: {}, general: null });
    setProblem(null);
    setEditing(true);
  };
  const cancel = () => {
    if (isNew) onCancelNew();
    else setEditing(false);
  };

  const refuse = (err: unknown) => {
    if (err instanceof ApiError) {
      const r = serverErrors(err.code, err.message);
      if (r.general !== null || Object.keys(r.fields).length > 0) {
        setRefused(r);
        return;
      }
    }
    setProblem(errorMessage(err));
  };

  const save = async () => {
    setTried(true);
    if (Object.keys(clientErrors).length > 0) return;
    setBusy(true);
    setRefused({ fields: {}, general: null });
    setProblem(null);
    try {
      const body = toBody(form);
      if (isNew) {
        const res = await createScenario(body);
        onSaved(res.scenario, true);
      } else {
        const { key, ...rest } = body;
        const res = await updateScenario(key, rest);
        setEditing(false);
        onSaved(res.scenario, false);
      }
    } catch (err) {
      refuse(err);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!scenario) return;
    setBusy(true);
    try {
      await deleteScenario(scenario.key);
      onDeleted(scenario.key);
    } catch (err) {
      setConfirm(false);
      refuse(err);
    } finally {
      setBusy(false);
    }
  };

  const mentioned = mentionsIn(form.steps);
  const completingChoices = COMPLETING_ACTIONS.filter((a) => mentioned.includes(a) || a === form.completes_with);
  const diagramScenario: Scenario = editing ? form : toScenario(scenario as ScenarioListItem);

  return (
    <section className="sc-panel card" aria-label={isNew ? 'New scenario' : 'Scenario'}>
      <header className="sc-panel__head">
        <div>
          <p className="sc-eyebrow">{isNew ? 'New scenario' : 'Scenario'}</p>
          <h2 className="sc-panel__title" dir="auto">
            {(editing ? form.title : (scenario as ScenarioListItem).title).trim() || 'Untitled'}
          </h2>
        </div>
        <div className="sc-tabs" role="tablist" aria-label="Scenario views">
          {(['details', 'diagram'] as const).map((t) => (
            <button key={t} type="button" role="tab" id={`sc-tab-${t}`} aria-selected={tab === t} aria-controls="sc-tabpanel" className="sc-tabs__tab" onClick={() => setTab(t)}>
              {t === 'details' ? 'Details' : 'Diagram'}
            </button>
          ))}
        </div>
      </header>

      <div role="tabpanel" id="sc-tabpanel" aria-labelledby={`sc-tab-${tab}`} className="sc-panel__body">
        {refused.general && <Notice tone="error">{refused.general}</Notice>}
        {problem && <Notice tone="error">{problem}</Notice>}

        {tab === 'diagram' && <ScenarioDiagram scenario={diagramScenario} ctx={ctx} />}

        {tab === 'details' && !editing && scenario && (
          <ReadView
            scenario={scenario}
            ctx={ctx}
            actionNames={actionNames}
            canEdit={canEdit}
            onEdit={startEditing}
          />
        )}

        {tab === 'details' && editing && (
          <form
            className="sc-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <Field
              label="Title"
              value={form.title}
              maxLength={80}
              error={errors.title}
              onChange={(v) => set({ title: v, ...(isNew && !keyTouched ? { key: keyFromTitle(v) } : {}) })}
            />
            {isNew && (
              <Field
                label="Key"
                value={form.key}
                maxLength={48}
                error={errors.key}
                hint="Fixed once saved. Lower-case letters, digits and _."
                onChange={(v) => {
                  setKeyTouched(true);
                  set({ key: v });
                }}
              />
            )}
            <Field
              label="When it applies"
              value={form.when_applies}
              multiline
              rows={3}
              maxLength={300}
              error={errors.when_applies}
              hint="Describe the patient's situation: the assistant matches messages against this."
              onChange={(v) => set({ when_applies: v })}
            />
            <StepsField value={form.steps} onChange={(v) => set({ steps: v })} actions={ctx.actions} error={errors.steps} />

            <div className="field">
              <span className="field__label" id="sc-policy-label">
                Policy
              </span>
              <Segmented label="Policy" value={form.policy} options={POLICY_CHOICES} onChange={(v) => set({ policy: v, ...(v === 'human' ? {} : { holding: null }) })} />
              <span className="sc-hint">{POLICY_CHOICES.find((p) => p.value === form.policy)?.hint}.</span>
            </div>

            <div className="sc-form__row">
              <div className="sc-form__cell">
                <Select
                  label="Team"
                  value={form.team_key ?? ''}
                  options={[{ value: '', label: 'Choose a team' }, ...ctx.teams.map((t) => ({ value: t.key, label: t.name }))]}
                  onChange={(v) => set({ team_key: v === '' ? null : v })}
                />
                {errors.team_key && <span className="field__error">{errors.team_key}</span>}
              </div>
              <div className="sc-form__cell">
                <Select
                  label="Priority"
                  value={form.priority}
                  options={(Object.keys(PRIORITY_LABELS) as PriorityKey[]).map((p) => ({ value: p, label: PRIORITY_LABELS[p] }))}
                  onChange={(v) => set({ priority: v })}
                />
              </div>
            </div>

            {form.policy === 'human' && (
              <div className="sc-form__cell">
                <Select
                  label="Holding message"
                  value={form.holding ?? ''}
                  options={[
                    { value: '', label: `${HOLDING_LABELS.person_handoff} (default)` },
                    ...(Object.keys(HOLDING_LABELS) as HoldingKey[]).filter((k) => k !== 'person_handoff').map((k) => ({ value: k, label: HOLDING_LABELS[k] })),
                  ]}
                  onChange={(v) => set({ holding: v === '' ? null : (v as HoldingKey) })}
                />
                {errors.holding && <span className="field__error">{errors.holding}</span>}
              </div>
            )}

            <div className="sc-form__cell">
              <Select
                label="Completes when"
                value={form.completes_with ?? ''}
                options={[{ value: '', label: 'None' }, ...completingChoices.map((a) => ({ value: a, label: `@${a} runs` }))]}
                onChange={(v) => set({ completes_with: v === '' ? null : (v as Scenario['completes_with']) })}
              />
              {errors.completes_with ? (
                <span className="field__error">{errors.completes_with}</span>
              ) : (
                <span className="sc-hint">Choose one of the write actions the steps mention.</span>
              )}
            </div>

            <fieldset className="sc-channels">
              <legend className="field__label">Works on</legend>
              {(Object.keys(CHANNEL_LABELS) as ChannelKey[]).map((c) => (
                <label key={c} className="sc-check">
                  <input
                    type="checkbox"
                    checked={form.channels.includes(c)}
                    onChange={(e) => set({ channels: e.target.checked ? [...form.channels, c] : form.channels.filter((x) => x !== c) })}
                  />
                  {CHANNEL_LABELS[c]}
                </label>
              ))}
              {errors.channels && <span className="field__error">{errors.channels}</span>}
            </fieldset>

            <Openers value={form.openers} error={errors.openers} onChange={(v) => set({ openers: v })} />

            <Toggle checked={form.enabled} onChange={(v) => set({ enabled: v })} label="On: the assistant may use this scenario" />

            {confirm && scenario && (
              <Notice tone="warn">
                <span>Delete this scenario? It cannot be undone, and a scenario the assistant has used cannot be deleted.</span>
                <span className="sc-confirm">
                  <Button variant="danger" small busy={busy} onClick={() => void remove()}>
                    Delete
                  </Button>
                  <Button variant="secondary" small onClick={() => setConfirm(false)}>
                    Keep it
                  </Button>
                </span>
              </Notice>
            )}

            <div className="sc-actions">
              <Button type="submit" busy={busy}>
                Save
              </Button>
              <Button variant="secondary" onClick={cancel} disabled={busy}>
                Cancel
              </Button>
              {!isNew && (
                <span className="sc-menu">
                  <button type="button" className="sc-menu__button" aria-label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
                    <MoreHorizontal size={18} aria-hidden />
                  </button>
                  {menu && (
                    <span className="sc-menu__list" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="sc-menu__item sc-menu__item--danger"
                        onClick={() => {
                          setMenu(false);
                          setConfirm(true);
                        }}
                      >
                        Delete scenario
                      </button>
                    </span>
                  )}
                </span>
              )}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

function Openers({ value, error, onChange }: { value: string[]; error?: string | null; onChange: (v: string[]) => void }) {
  const id = useId();
  return (
    <fieldset className="sc-openers">
      <legend className="field__label">Openers</legend>
      <span className="sc-hint">Messages the Playground offers to start this scenario. Up to 5.</span>
      {value.map((o, i) => (
        <div key={i} className="sc-openers__row">
          <input id={`${id}-${i}`} className="input" aria-label={`Opener ${i + 1}`} value={o} maxLength={160} onChange={(e) => onChange(value.map((x, j) => (j === i ? e.target.value : x)))} />
          <button type="button" className="sc-icon-button" aria-label={`Remove opener ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
            <X size={15} aria-hidden />
          </button>
        </div>
      ))}
      {value.length < 5 && (
        <Button variant="secondary" small onClick={() => onChange([...value, ''])}>
          <Plus size={14} aria-hidden />
          Add opener
        </Button>
      )}
      {error && <span className="field__error">{error}</span>}
    </fieldset>
  );
}

function ReadView({
  scenario,
  ctx,
  actionNames,
  canEdit,
  onEdit,
}: {
  scenario: ScenarioListItem;
  ctx: EditorContext;
  actionNames: string[];
  canEdit: boolean;
  onEdit: () => void;
}) {
  const team = ctx.teams.find((t) => t.key === scenario.team_key)?.name ?? 'No team';
  const lines = stepLines(scenario.steps, actionNames);
  const info = (name: string): ActionInfo | undefined => ctx.actions.find((a) => a.name === name);
  return (
    <div className="sc-read">
      <p className="sc-when" dir="auto">
        <span className="sc-when__label">When it applies · </span>
        {scenario.when_applies}
      </p>

      <h3 className="section-label">How to handle</h3>
      {lines.length === 0 ? (
        <p className="muted">No steps yet.</p>
      ) : (
        <ol className="sc-steps-list">
          {lines.map((l) => (
            <li key={l.n} className="sc-step" dir="auto">
              <span className="sc-step__n">{l.n}</span>
              <span className="sc-step__text">
                {l.parts.map((p, i) => ('text' in p ? <span key={i}>{p.text}</span> : <Chip key={i} name={p.action} known={p.known} />))}
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="sc-hint sc-hint--box">Type @ to insert a practice-system action or a built-in step like a private note, a label or a handoff.</p>

      <h3 className="section-label">Actions used</h3>
      {scenario.actions.length === 0 ? (
        <p className="muted">None.</p>
      ) : (
        <p className="sc-chips">
          {scenario.actions.map((a) => (
            <span key={a} className="sc-used">
              <Chip name={a} known={info(a) !== undefined} />
              {info(a)?.kind === 'write' && <Tag tone="gold">write</Tag>}
            </span>
          ))}
        </p>
      )}

      <dl className="sc-facts">
        <div>
          <dt>Policy</dt>
          <dd>{POLICY_CHOICES.find((p) => p.value === scenario.policy)?.label}</dd>
        </div>
        <div>
          <dt>Team</dt>
          <dd>{team}</dd>
        </div>
        <div>
          <dt>Priority</dt>
          <dd>{PRIORITY_LABELS[scenario.priority]}</dd>
        </div>
        {scenario.policy === 'human' && (
          <div>
            <dt>Holding message</dt>
            <dd>{HOLDING_LABELS[scenario.holding ?? 'person_handoff']}</dd>
          </div>
        )}
        {scenario.completes_with && (
          <div>
            <dt>Completes when</dt>
            <dd>
              <Chip name={scenario.completes_with} /> runs
            </dd>
          </div>
        )}
      </dl>

      {scenario.openers.length > 0 && (
        <>
          <h3 className="section-label">Openers</h3>
          <ul className="sc-openers-list">
            {scenario.openers.map((o) => (
              <li key={o} dir="auto">
                {o}
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="sc-read__foot">
        <p className="sc-works">Works on: {channelsLine(scenario.channels)}</p>
        <div className="sc-actions">
          {canEdit && <Button variant="secondary" onClick={onEdit}>Edit</Button>}
          <Button variant="secondary" onClick={() => navigate(`/playground?scenario=${encodeURIComponent(scenario.key)}`)}>
            Test in Playground
          </Button>
        </div>
      </div>
    </div>
  );
}
