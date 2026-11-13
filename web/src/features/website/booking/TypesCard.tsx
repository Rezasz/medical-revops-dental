import { useState } from 'react';
import { errorMessage } from '../../../lib/api';
import { Notice, Toggle } from '../../../ui';
import type { BookingClient, BookingSettings } from './api';
import { typeRows, withSelfBookable, WORDS } from './model';

/**
 * Online booking's visit types (PM consult 49, ruling 1): one row per type, the online ones first. A writer's toggle
 * reads FD-28's rules, flips that type's `self_bookable` and puts the whole rules back, as the Schedule page does. The
 * other types are greyed, with no control.
 */
export function TypesCard({ settings, write, client, onSaved }: { settings: BookingSettings; write: boolean; client: BookingClient; onSaved(): Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = typeRows(settings.types, write);

  const flip = async (type: string, on: boolean) => {
    setBusy(type);
    setError(null);
    try {
      await client.saveRules(withSelfBookable(await client.rules(), type, on));
      await onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="booking-section">
      <h2 className="booking-card__title">{WORDS.bookingTitle}</h2>
      <p className="booking-card__sub">{WORDS.bookingSub}</p>
      {error !== null && <Notice tone="error">{error}</Notice>}
      <ul className="booking-rows">
        {rows.map((r) => (
          <li key={r.type} className={`booking-row ${r.greyed ? 'booking-row--greyed' : ''}`}>
            <span className="booking-row__text">
              <span className="booking-row__name">{r.label}</span>
              <span className="booking-row__meta">
                {r.minutes}
                {r.note !== null && ` · ${r.note}`}
              </span>
            </span>
            {r.toggle ? (
              <Toggle checked={r.on} disabled={busy !== null} onChange={(on) => void flip(r.type, on)} label={<span className="sr-only">{`Patients can book ${r.label} online`}</span>} />
            ) : (
              !r.greyed && <span className={`booking-row__state ${r.on ? 'booking-row__state--on' : ''}`}>{r.on ? 'On' : 'Off'}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
