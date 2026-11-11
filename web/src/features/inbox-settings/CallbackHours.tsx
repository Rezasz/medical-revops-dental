import type { CallbackHours, TeamCallbackHours, Weekday } from '@contracts';
import { Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Card, Empty, Notice, Spinner, Toast, useAction } from '../../ui';
import { loadCallbackHours, loadTeams, saveCallbackHours, useLoad, writeErrorText, type TeamView } from './api';
import { WEEKDAYS, WEEKDAY_LABELS, hoursPayload, leadMinutesError, quarterHours, rangeErrors, type LocalTime } from './model';

type Ranges = NonNullable<TeamCallbackHours['days'][Weekday]>;

const FIRST = '06:00';
const LAST = '20:00';
const CHOICES = quarterHours(FIRST, LAST);
const NEW_RANGE: [LocalTime, LocalTime] = ['09:00', '12:00'];
const EMPTY: TeamCallbackHours = { days: {}, per_slot: 1 };

/** The choices for a time select: 06:00 to 20:00, and the saved value when it lies outside them. */
const choicesWith = (value: LocalTime): LocalTime[] => (CHOICES.includes(value) ? CHOICES : [...CHOICES, value].sort());

function TimeSelect({ label, value, onChange }: { label: string; value: LocalTime; onChange: (v: LocalTime) => void }) {
  return (
    <select className="select is-time" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {choicesWith(value).map((t) => (
        <option key={t} value={t}>
          {t}
        </option>
      ))}
    </select>
  );
}

function Day({ team, day, ranges, error, onChange }: { team: TeamView; day: Weekday; ranges: Ranges; error: string | undefined; onChange: (next: Ranges) => void }) {
  const name = `${team.name} ${WEEKDAY_LABELS[day]}`;
  const add = () => {
    // The next range starts where the last one ends, three hours long, and stays inside the choices.
    const last = ranges.at(-1);
    if (!last) return onChange([[...NEW_RANGE]]);
    const from = last[1] < LAST ? last[1] : last[0];
    const to = quarterHours(from, LAST).at(Math.min(12, quarterHours(from, LAST).length - 1)) ?? LAST;
    onChange([...ranges, [from, to]]);
  };
  return (
    <div className="is-day" role="group" aria-label={name}>
      <span className="is-day__name">{WEEKDAY_LABELS[day]}</span>
      <div className="is-day__ranges">
        {ranges.length === 0 && <span className="muted small is-day__closed">No calls</span>}
        {ranges.map(([from, to], i) => (
          <div className="is-range" key={i}>
            <TimeSelect label={`${name} range ${i + 1} from`} value={from} onChange={(v) => onChange(ranges.map((r, j) => (j === i ? [v, r[1]] : r)))} />
            <span className="muted" aria-hidden>
              to
            </span>
            <TimeSelect label={`${name} range ${i + 1} to`} value={to} onChange={(v) => onChange(ranges.map((r, j) => (j === i ? [r[0], v] : r)))} />
            <button type="button" className="is-icon" aria-label={`Remove ${name} range ${i + 1}`} onClick={() => onChange(ranges.filter((_, j) => j !== i))}>
              <X size={16} aria-hidden />
            </button>
          </div>
        ))}
        {error && (
          <span className="field__error" role="alert">
            {error}
          </span>
        )}
      </div>
      <button type="button" className="is-icon is-icon--add" aria-label={`Add a range on ${name}`} onClick={add}>
        <Plus size={16} aria-hidden />
      </button>
    </div>
  );
}

function TeamWeek({ team, hours, errors, onChange }: { team: TeamView; hours: TeamCallbackHours; errors: Partial<Record<Weekday, string>>; onChange: (next: TeamCallbackHours) => void }) {
  const open = WEEKDAYS.some((d) => (hours.days[d]?.length ?? 0) > 0);
  return (
    <Card
      className="is-week"
      title={
        <div className="is-team__head">
          <h3>{team.name}</h3>
          <code className="is-key">{team.key}</code>
        </div>
      }
    >
      <div className="is-per-slot">
        <label className="field__label" htmlFor={`per-slot-${team.key}`}>
          Calls per 15 minutes
        </label>
        <select id={`per-slot-${team.key}`} className="select is-time" value={hours.per_slot} onChange={(e) => onChange({ ...hours, per_slot: Number(e.target.value) })}>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
      {!open && <p className="muted small">No callback hours — this team is never offered as a callback.</p>}
      <div className="is-days">
        {WEEKDAYS.map((d) => (
          <Day key={d} team={team} day={d} ranges={hours.days[d] ?? []} error={errors[d]} onChange={(next) => onChange({ ...hours, days: { ...hours.days, [d]: next } })} />
        ))}
      </div>
    </Card>
  );
}

/** Callback hours of every team, one Save. `version` changes when a team is added, renamed or removed. */
export function CallbackHoursSection({ version }: { version: number }) {
  const teams = useLoad(loadTeams, [version]);
  const loaded = useLoad(loadCallbackHours, []);
  const [draft, setDraft] = useState<CallbackHours | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [toast, setToast] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (loaded.data) {
      setDraft(loaded.data);
      setSaved(JSON.stringify(loaded.data));
    }
  }, [loaded.data]);

  const keys = teams.data?.map((t) => t.key) ?? [];
  const errorsOf = (d: CallbackHours, key: string) => rangeErrors(d.teams[key]?.days ?? {});
  const save = useAction(async () => {
    if (!draft) return;
    setShown(true);
    const payload = hoursPayload(draft, keys);
    if (leadMinutesError(payload.lead_minutes) !== null || keys.some((k) => Object.keys(errorsOf(payload, k)).length > 0)) return;
    let next: CallbackHours;
    try {
      next = await saveCallbackHours(payload);
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    setDraft(next);
    setSaved(JSON.stringify(next));
    setShown(false);
    setToast(true);
  });

  if ((loaded.error || teams.error) && (!draft || !teams.data)) return <Notice tone="error">{loaded.error ?? teams.error}</Notice>;
  if (!draft || !teams.data) return <Spinner />;
  const leadError = leadMinutesError(draft.lead_minutes);
  const dirty = JSON.stringify(hoursPayload(draft, keys)) !== JSON.stringify(hoursPayload(JSON.parse(saved ?? 'null') as CallbackHours, keys));
  const anyError = leadError !== null || keys.some((k) => Object.keys(errorsOf(draft, k)).length > 0);
  return (
    <div className="stack">
      {teams.data.length === 0 && <Empty>No teams yet.</Empty>}
      <div className="is-weeks">
        {teams.data.map((t) => (
          <TeamWeek
            key={t.key}
            team={t}
            hours={draft.teams[t.key] ?? EMPTY}
            errors={errorsOf(draft, t.key)}
            onChange={(next) => setDraft({ ...draft, teams: { ...draft.teams, [t.key]: next } })}
          />
        ))}
      </div>
      <Card>
        <div className="is-lead">
          <label className="field__label" htmlFor="lead-minutes">
            Earliest callback
          </label>
          <div className="is-lead__row">
            <input
              id="lead-minutes"
              className="input is-promise__num"
              type="number"
              inputMode="numeric"
              min={15}
              max={240}
              aria-invalid={leadError ? true : undefined}
              value={Number.isNaN(draft.lead_minutes) ? '' : draft.lead_minutes}
              onChange={(e) => setDraft({ ...draft, lead_minutes: e.target.value.trim() === '' ? Number.NaN : Number(e.target.value) })}
            />
            <span className="muted">minutes from now</span>
          </div>
          {leadError && <span className="field__error">{leadError}</span>}
        </div>
        {shown && anyError && <Notice tone="error">Fix the times marked above, then save.</Notice>}
        {save.error && <Notice tone="error">{save.error}</Notice>}
        <div className="btn-row">
          <Button busy={save.busy} disabled={!dirty} onClick={() => void save.run()}>
            Save
          </Button>
        </div>
      </Card>
      {toast && <Toast onClose={() => setToast(false)}>Callback hours saved.</Toast>}
    </div>
  );
}
