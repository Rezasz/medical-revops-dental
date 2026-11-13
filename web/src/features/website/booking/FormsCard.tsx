import type { SiteForm } from '@contracts';
import { useState } from 'react';
import { errorMessage } from '../../../lib/api';
import { Button, Notice, Toggle } from '../../../ui';
import type { BookingClient } from './api';
import { FormDialog } from './FormDialog';
import { formRows, WORDS } from './model';

/**
 * Lead-capture forms (plan FD-69 "The tab"): one row per form with its path, team and 30-day count. A writer gets New
 * form, each form's edit and its on/off toggle; everyone else reads.
 */
export function FormsCard({ forms, write, client, onChanged }: { forms: SiteForm[]; write: boolean; client: BookingClient; onChanged(): Promise<void> }) {
  // undefined: no dialog; null: a new form.
  const [editing, setEditing] = useState<SiteForm | null | undefined>(undefined);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = formRows(forms, write);

  const setEnabled = async (id: number, enabled: boolean) => {
    setBusy(id);
    setError(null);
    try {
      await client.setFormEnabled(id, enabled);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="booking-section">
      <div className="booking-card__head">
        <h2 className="booking-card__title">{WORDS.formsTitle}</h2>
        {write && (
          <Button variant="secondary" small onClick={() => setEditing(null)}>
            + {WORDS.newForm}
          </Button>
        )}
      </div>
      <p className="booking-card__sub">{WORDS.formsSub}</p>
      {error !== null && <Notice tone="error">{error}</Notice>}
      {rows.length === 0 ? (
        <p className="booking-row__meta">No forms yet.</p>
      ) : (
        <ul className="booking-rows">
          {rows.map((r) => (
            <li key={r.id} className={`booking-row ${r.enabled ? '' : 'booking-row--off'}`}>
              <span className="booking-row__text">
                <span className="booking-row__name">{r.name}</span>
                <span className="booking-row__path">{r.path}</span>
                <span className="booking-row__meta">
                  {r.routed} · {r.count}
                </span>
              </span>
              {r.edit && (
                <Button variant="ghost" small aria-label={`Edit ${r.name}`} onClick={() => setEditing(forms.find((f) => f.id === r.id) ?? null)}>
                  Edit
                </Button>
              )}
              {r.toggle ? (
                <Toggle checked={r.enabled} disabled={busy !== null} onChange={(on) => void setEnabled(r.id, on)} label={<span className="sr-only">{`${r.name} is on`}</span>} />
              ) : (
                <span className={`booking-row__state ${r.enabled ? 'booking-row__state--on' : ''}`}>{r.enabled ? 'On' : 'Off'}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing !== undefined && (
        <FormDialog
          form={editing}
          client={client}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            void onChanged();
          }}
        />
      )}
    </div>
  );
}
