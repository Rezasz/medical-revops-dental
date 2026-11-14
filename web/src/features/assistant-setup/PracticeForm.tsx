import { PRACTICE_TIME_ZONE, type OpeningHours, type PracticeProfile, type Weekday } from '@contracts';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { formatPhone, practiceToday } from '../../lib/format';
import { Button, Field, Toggle } from '../../ui';
import { saveProfile } from './api';
import { hoursErrors, isPastDate, QUARTER_HOURS, toE164 } from './model';
import { SaveRow, SetupSection, useDraft } from './PersonaForm';

const DAYS: { day: Weekday; label: string }[] = [
  { day: 'mon', label: 'Monday' },
  { day: 'tue', label: 'Tuesday' },
  { day: 'wed', label: 'Wednesday' },
  { day: 'thu', label: 'Thursday' },
  { day: 'fri', label: 'Friday' },
  { day: 'sat', label: 'Saturday' },
  { day: 'sun', label: 'Sunday' },
];
const OPENS_BY_DEFAULT: OpeningHours = { open: '09:00', close: '17:00' };

/** The form's text fields: what is typed, before it is shaped into the profile the server takes. */
interface Draft {
  name: string;
  phone: string;
  email: string;
  website: string;
  line1: string;
  city: string;
  state: string;
  zip: string;
  hours: PracticeProfile['hours'];
  holidays: string[];
}

const draftOf = (p: PracticeProfile): Draft => ({
  name: p.name,
  phone: formatPhone(p.phone),
  email: p.email,
  website: p.website ?? '',
  line1: p.address.line1,
  city: p.address.city,
  state: p.address.state,
  zip: p.address.zip,
  hours: p.hours,
  holidays: [...p.holidays].sort(),
});

const profileOf = (d: Draft): PracticeProfile => ({
  name: d.name.trim(),
  phone: toE164(d.phone),
  email: d.email.trim(),
  website: d.website.trim() === '' ? null : d.website.trim(),
  address: { line1: d.line1.trim(), city: d.city.trim(), state: d.state.trim().toUpperCase(), zip: d.zip.trim() },
  hours: d.hours,
  holidays: [...new Set(d.holidays)].sort(),
});

/** The server's refusal of the profile names paths (`address.zip`, `hours.mon`, `holidays.0`): one message per path. */
function profileRefusal(err: unknown): { fields: Record<string, string>; message: string | null } {
  if (err instanceof ApiError && err.code === 'invalid_request' && err.message.startsWith('invalid: ')) {
    return { fields: Object.fromEntries(err.message.slice('invalid: '.length).split(', ').map((f) => [f, 'Not accepted.'])), message: null };
  }
  return { fields: {}, message: errorMessage(err) };
}

function TimeSelect({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled: boolean }) {
  // A stored time off the quarter hours stays selectable, so opening the page never changes what is saved.
  const options = QUARTER_HOURS.includes(value) ? QUARTER_HOURS : [...QUARTER_HOURS, value].sort();
  return (
    <select className="select su-time" aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {options.map((t) => (
        <option key={t} value={t}>
          {t}
        </option>
      ))}
    </select>
  );
}

/** "Your practice" (#practice): name, contact details, opening hours and holidays. The time zone is shown, not stored. */
export function PracticeForm({ saved, admin, now, onSaved }: { saved: PracticeProfile; admin: boolean; now: Date; onSaved: (p: PracticeProfile) => void }) {
  const { draft, setDraft, dirty, reset } = useDraft(draftOf(saved));
  const [server, setServer] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newHoliday, setNewHoliday] = useState('');
  const today = practiceToday(now);

  const days = hoursErrors(draft.hours);
  const local: Record<string, string> = {};
  for (const [day, message] of Object.entries(days)) local[`hours.${day}`] = message;
  if (draft.name.trim() === '') local.name = 'Required.';
  const errors: Record<string, string> = { ...server, ...local };
  const change = (next: Draft): void => {
    setDraft(next);
    setServer({});
    setFailure(null);
  };
  const text = (key: 'name' | 'phone' | 'email' | 'website' | 'line1' | 'city' | 'state' | 'zip') => ({
    value: draft[key],
    onChange: (v: string) => change({ ...draft, [key]: v }),
    disabled: !admin,
  });

  const setDay = (day: Weekday, range: OpeningHours | null): void => change({ ...draft, hours: { ...draft.hours, [day]: range } });

  const addHoliday = (): void => {
    if (newHoliday === '' || draft.holidays.includes(newHoliday)) return;
    change({ ...draft, holidays: [...draft.holidays, newHoliday].sort() });
    setNewHoliday('');
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    try {
      const { profile } = await saveProfile(profileOf(draft));
      reset(draftOf(profile));
      setServer({});
      onSaved(profile);
    } catch (err) {
      const r = profileRefusal(err);
      setServer(r.fields);
      setFailure(r.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SetupSection id="practice" step="04" title="Your practice" sub="Contact details patients and the assistant quote, and when you are open." what="the practice details">
      <Field label="Practice name" {...text('name')} error={errors.name} />
      <div className="su-grid">
        <Field label="Phone" {...text('phone')} type="tel" inputMode="tel" hint="US number, like (602) 555-0100" error={errors.phone} />
        <Field label="Email" {...text('email')} type="email" inputMode="email" error={errors.email} />
      </div>
      <Field label="Website" {...text('website')} placeholder="https://" hint="Optional" error={errors.website} />
      <Field label="Address" {...text('line1')} error={errors['address.line1']} />
      <div className="su-grid su-grid--3">
        <Field label="City" {...text('city')} error={errors['address.city']} />
        <Field label="State" {...text('state')} hint="Two letters" error={errors['address.state']} />
        <Field label="ZIP" {...text('zip')} inputMode="numeric" hint="Five digits" error={errors['address.zip']} />
      </div>

      <fieldset className="su-hours">
        <legend className="field__label">Opening hours</legend>
        {DAYS.map(({ day, label }) => {
          const range = draft.hours[day];
          return (
            <div key={day} className="su-day">
              <span className="su-day__name">{label}</span>
              <Toggle checked={range !== null} disabled={!admin} label={range === null ? 'Closed' : 'Open'} onChange={(open) => setDay(day, open ? OPENS_BY_DEFAULT : null)} />
              {range !== null && (
                <span className="su-day__times">
                  <TimeSelect label={`${label} opens`} value={range.open} disabled={!admin} onChange={(open) => setDay(day, { ...range, open })} />
                  <span aria-hidden>to</span>
                  <TimeSelect label={`${label} closes`} value={range.close} disabled={!admin} onChange={(close) => setDay(day, { ...range, close })} />
                </span>
              )}
              {(errors[`hours.${day}`] ?? null) && <span className="field__error su-day__error">{errors[`hours.${day}`]}</span>}
            </div>
          );
        })}
        <p className="su-note">Time zone: Arizona ({PRACTICE_TIME_ZONE}), no daylight saving.</p>
      </fieldset>

      <fieldset className="su-holidays">
        <legend className="field__label">Holidays</legend>
        {draft.holidays.length === 0 ? (
          <p className="su-note">No holidays set. The practice is closed on the days you add.</p>
        ) : (
          <ul className="su-holidays__list">
            {draft.holidays.map((d, i) => (
              <li key={d} className={`su-holiday ${isPastDate(d, today) ? 'su-holiday--past' : ''}`}>
                <span className="su-holiday__date">{d}</span>
                {admin && (
                  <button type="button" className="su-icon" aria-label={`Remove ${d}`} onClick={() => change({ ...draft, holidays: draft.holidays.filter((_, j) => j !== i) })}>
                    <X size={14} aria-hidden />
                  </button>
                )}
                {errors[`holidays.${i}`] && <span className="field__error">{errors[`holidays.${i}`]}</span>}
              </li>
            ))}
          </ul>
        )}
        {admin && (
          <div className="su-holidays__add">
            <input className="input su-date" type="date" aria-label="Holiday date" value={newHoliday} onChange={(e) => setNewHoliday(e.target.value)} />
            <Button small variant="secondary" disabled={newHoliday === ''} onClick={addHoliday}>
              <Plus size={14} aria-hidden /> Add holiday
            </Button>
          </div>
        )}
      </fieldset>
      <SaveRow admin={admin} dirty={dirty} valid={Object.keys(local).length === 0} busy={busy} error={failure} onSave={() => void save()} />
    </SetupSection>
  );
}
