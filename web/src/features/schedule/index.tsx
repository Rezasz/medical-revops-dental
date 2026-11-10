import type { AppointmentTypeRule, SchedulingRules, SchedulingTemplate } from '@contracts';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { Button, Card, Chip, Notice, Spinner, Toast, Toggle } from '../../ui';
import { BLOCK_LABELS, CHIP_BLOCKS, MAX_NOTICE_MINUTES, clockLabel, editRule, heldLabel, providerFromKey, providerKey, ruleProblem, toggleBlock, weekGrid } from './model';
import './schedule.css';

/** Saves the rules; the server's own copy comes back. */
export async function saveRules(rules: SchedulingRules): Promise<SchedulingRules> {
  return (await api('PUT /api/scheduling/rules', { body: { rules } })).rules;
}

interface ViewProps {
  rules: SchedulingRules;
  /** null: not loaded, or could not be read (see `templateError`) */
  template: SchedulingTemplate | null;
  templateError: string | null;
  dirty: boolean;
  saving: boolean;
  error: string | null;
  onChange: (rules: SchedulingRules) => void;
  onSave: () => void;
}

const num = (value: string): number => (value.trim() === '' ? 0 : Number(value));

function ProviderSelect({ rule, template, onChange }: { rule: AppointmentTypeRule; template: SchedulingTemplate | null; onChange: (p: AppointmentTypeRule['provider']) => void }) {
  const options = [
    { key: 'kind:dentist', label: 'Any dentist' },
    { key: 'kind:hygienist', label: 'Any hygienist' },
    ...(template?.providers.map((p) => ({ key: `id:${p.id}`, label: p.name })) ?? []),
  ];
  const current = providerKey(rule.provider);
  // A rule that names a provider the template does not list (or while it is unread) still shows what it says.
  if (!options.some((o) => o.key === current)) options.push({ key: current, label: 'Named provider' });
  return (
    <select className="select" aria-label={`${rule.label || rule.type} provider`} value={current} onChange={(e) => onChange(providerFromKey(e.target.value))}>
      {options.map((o) => (
        <option key={o.key} value={o.key}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function TypeRow({ rule, template, onEdit }: { rule: AppointmentTypeRule; template: SchedulingTemplate | null; onEdit: (patch: Partial<AppointmentTypeRule>) => void }) {
  const name = rule.label || rule.type;
  const problem = ruleProblem(rule);
  return (
    <div className="schedule__type" role="group" aria-label={name}>
      <label className="schedule__field schedule__field--name">
        <span className="field__label">Name</span>
        <input className="input" aria-label={`${name} name`} value={rule.label} maxLength={60} onChange={(e) => onEdit({ label: e.target.value })} />
      </label>
      <label className="schedule__field">
        <span className="field__label">Minutes</span>
        <input className="input" aria-label={`${name} minutes`} type="number" value={rule.minutes} min={15} max={240} step={15} inputMode="numeric" onChange={(e) => onEdit({ minutes: num(e.target.value) })} />
      </label>
      <div className="schedule__field">
        <span className="field__label">Provider</span>
        <ProviderSelect rule={rule} template={template} onChange={(provider) => onEdit({ provider })} />
      </div>
      <div className="schedule__field schedule__field--wide">
        <span className="field__label">Allowed blocks</span>
        <div className="schedule__chips">
          {CHIP_BLOCKS.map((kind) => (
            <Chip key={kind} selected={rule.blocks.includes(kind)} onClick={() => onEdit({ blocks: toggleBlock(rule.blocks, kind) })}>
              {BLOCK_LABELS[kind]}
            </Chip>
          ))}
        </div>
      </div>
      <div className="schedule__field">
        <span className="field__label">Online booking</span>
        <Toggle checked={rule.self_bookable} onChange={(self_bookable) => onEdit({ self_bookable })} label={rule.self_bookable ? 'Bookable' : 'Not bookable'} />
      </div>
      <label className="schedule__field">
        <span className="field__label">Notice (minutes)</span>
        <input className="input" aria-label={`${name} notice`} type="number" value={rule.min_notice_minutes} min={0} max={MAX_NOTICE_MINUTES} step={15} inputMode="numeric" onChange={(e) => onEdit({ min_notice_minutes: num(e.target.value) })} />
      </label>
      <label className="schedule__field schedule__field--wide">
        <span className="field__label">Note</span>
        <input className="input" aria-label={`${name} note`} value={rule.note ?? ''} maxLength={200} onChange={(e) => onEdit({ note: e.target.value.trim() === '' ? null : e.target.value })} />
      </label>
      {rule.production && <p className="muted small schedule__field--wide">A production type: major production blocks are kept for it.</p>}
      {problem && (
        <p className="field__error schedule__field--wide" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

function WeekTemplate({ template }: { template: SchedulingTemplate }) {
  const grid = weekGrid(template);
  return (
    <section className="card schedule__week" aria-label="Week template">
      <div className="card__title">
        <h3>Week template</h3>
      </div>
      <div className="schedule__scroll">
        <table className="schedule__grid">
          <thead>
            <tr>
              <th scope="col">Provider</th>
              {grid.days.map((d) => (
                <th scope="col" key={d.date}>
                  {d.label} <span className="muted">{d.date.slice(5)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((row) => (
              <tr key={row.provider.id}>
                <th scope="row">{row.provider.name}</th>
                {row.cells.map((blocks, i) => (
                  <td key={grid.days[i]!.date}>
                    {blocks.length === 0 && <span className="muted small">Closed</span>}
                    {blocks.map((b) => (
                      <div key={b.id} className="schedule__block" data-kind={b.kind}>
                        <strong>{BLOCK_LABELS[b.kind]}</strong>
                        <span>
                          {clockLabel(b.start)} to {clockLabel(b.end)}
                        </span>
                        {b.kind === 'emergency_reserve' && b.hold_until && <em>{heldLabel(b.hold_until)}</em>}
                      </div>
                    ))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The page's content, given its data: the types table (edited in place, one Save) and the template, read only. */
export function ScheduleView({ rules, template, templateError, dirty, saving, error, onChange, onSave }: ViewProps) {
  const blocked = rules.types.some((r) => ruleProblem(r) !== null);
  return (
    <div className="stack schedule">
      <Card title="Appointment types">
        <p className="muted small">
          {`Which visit may use which block, how long it takes and who sees it. Offers are at most ${rules.max_offers}. For a visit other than an emergency they are chosen in this order: times that match the preferences the patient stated, then (for a visit that is not a production type) time outside the production blocks, which are kept for production work, then the earliest. The offers of one provider on one day are at least ${rules.spread_minutes} minutes apart.`}
        </p>
        <div className="schedule__types">
          {rules.types.map((r) => (
            <TypeRow key={r.type} rule={r} template={template} onEdit={(patch) => onChange(editRule(rules, r.type, patch))} />
          ))}
        </div>
        <p className="muted small">Emergencies are offered today, then on the next open day; on each day the held reserve comes first, then other doctor time. Other types use the reserve only after it is released.</p>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="btn-row">
          <Button busy={saving} disabled={!dirty || blocked} onClick={onSave}>
            Save
          </Button>
        </div>
      </Card>
      {template && <WeekTemplate template={template} />}
      {templateError && <Notice tone="warn">The block template could not be read: {templateError}</Notice>}
      <p className="muted small">The block template is kept in Dentrix. Change blocks, lunch and held reserves there; this page only shows them.</p>
    </div>
  );
}

function describe(err: unknown): string {
  return err instanceof ApiError && err.code === 'no_pms' ? 'no practice-management connector is set up yet.' : errorMessage(err);
}

/** Settings → Schedule (admin). */
export function SchedulePage() {
  const [saved, setSaved] = useState<SchedulingRules | null>(null);
  const [draft, setDraft] = useState<SchedulingRules | null>(null);
  const [template, setTemplate] = useState<SchedulingTemplate | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, setToast] = useState(false);

  const load = useCallback(() => {
    api('GET /api/scheduling/rules').then(
      ({ rules }) => {
        setSaved(rules);
        setDraft(rules);
      },
      (err) => setLoadError(errorMessage(err)),
    );
    api('GET /api/scheduling/template', { query: {} }).then(
      (t) => {
        setTemplate(t);
        setTemplateError(null);
      },
      (err) => setTemplateError(describe(err)),
    );
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setSaveError(null);
    try {
      const next = await saveRules(draft);
      setSaved(next);
      setDraft(next);
      setToast(true);
    } catch (err) {
      setSaveError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (loadError) return <Notice tone="error">{loadError}</Notice>;
  if (!draft || !saved) return <Spinner />;
  return (
    <>
      <ScheduleView
        rules={draft}
        template={template}
        templateError={templateError}
        dirty={JSON.stringify(draft) !== JSON.stringify(saved)}
        saving={saving}
        error={saveError}
        onChange={setDraft}
        onSave={() => void save()}
      />
      {toast && <Toast onClose={() => setToast(false)}>Schedule rules saved.</Toast>}
    </>
  );
}
