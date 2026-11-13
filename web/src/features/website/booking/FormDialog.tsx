import { FORM_FIELDS, type SiteForm } from '@contracts';
import { useEffect, useId, useState } from 'react';
import { ApiError, errorMessage } from '../../../lib/api';
import { Button, Field, Notice, Segmented, Select, Sheet } from '../../../ui';
import type { BookingClient, TeamOption } from './api';
import { draftBody, draftFromForm, draftReady, FIELD_LABELS, firstTextCount, hitWords, keyFromName, type FormDraft } from './model';

// What a refused save means, by the server's code (Part 2's staff API). A 403 and anything else show the server's message.
const WORDS: Record<string, string> = {
  unknown_team: 'That team no longer exists. Pick another.',
  unknown_page: 'That page no longer exists.',
  duplicate: 'Another form already has that address.',
  limit: 'A site holds at most 10 forms.',
  not_found: 'That form is gone. Close this and reload the page.',
};
const INVALID: Record<string, string> = {
  name: 'the name',
  key: 'the address',
  fields: 'the fields (ask for a phone or an email)',
  team_key: 'the team',
  reply: 'who replies',
  first_text: 'the first text (it must say STOP, and use only {first_name} and {practice})',
};

const REPLIES = [
  { value: 'assistant' as const, label: 'The assistant' },
  { value: 'team' as const, label: 'The team' },
];

/**
 * New form, or a form's edit (PM consult 49, ruling 4): the fields as checkboxes, each with Required; the team; who
 * replies; and the first text with its counter. A save the guardrails refuse lists their hits under the text. The kit's
 * Sheet: a bottom sheet below 768px, a dialog from it (booking.css).
 */
export function FormDialog({ form, client, onClose, onSaved }: { form: SiteForm | null; client: BookingClient; onClose(): void; onSaved(form: SiteForm): void }) {
  const creating = form === null;
  const id = useId();
  const [teams, setTeams] = useState<TeamOption[] | null>(null);
  const [draft, setDraft] = useState<FormDraft | null>(null);
  const [keyEdited, setKeyEdited] = useState(!creating);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hits, setHits] = useState<string[]>([]);

  useEffect(() => {
    let alive = true;
    client.teams().then(
      (t) => {
        if (!alive) return;
        setTeams(t);
        setDraft((d) => d ?? draftFromForm(form, t));
      },
      (err: unknown) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, [client, form]);

  const edit = (patch: Partial<FormDraft>) => setDraft((d) => (d === null ? d : { ...d, ...patch }));

  const save = async () => {
    if (draft === null) return;
    setBusy(true);
    setError(null);
    setHits([]);
    try {
      const body = draftBody(draft, creating);
      onSaved(creating ? await client.createForm({ ...body, key: draft.key }) : await client.updateForm(form.id, body));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'guardrail') setHits(hitWords(err.message));
      else if (err instanceof ApiError && err.code === 'invalid') {
        const named = err.message.split(',').map((f) => INVALID[f.trim()] ?? f.trim());
        setError(`Check ${named.join(', ')}.`);
      } else setError(err instanceof ApiError ? (WORDS[err.code] ?? errorMessage(err)) : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open title={creating ? 'New form' : `Edit ${form.name}`} onClose={onClose}>
      {draft === null || teams === null ? (
        error !== null ? <Notice tone="error">{error}</Notice> : <div className="spinner" role="status" aria-label="Loading" />
      ) : (
        <form
          className="booking-dialog"
          onSubmit={(e) => {
            e.preventDefault();
            if (draftReady(draft, creating) && !busy) void save();
          }}
        >
          <Field
            label="Form name"
            value={draft.name}
            maxLength={60}
            onChange={(name) => edit(creating && !keyEdited ? { name, key: keyFromName(name) } : { name })}
          />
          {creating && (
            <Field
              label="Address"
              value={draft.key}
              maxLength={40}
              hint={`/forms/${draft.key || '…'}`}
              onChange={(key) => {
                setKeyEdited(true);
                edit({ key });
              }}
            />
          )}

          <fieldset className="booking-fields">
            <legend className="field__label">Fields</legend>
            <p className="booking-row__meta">Ask for a phone or an email. A phone comes with a box to agree to texts.</p>
            {FORM_FIELDS.map((f) => {
              const v = draft.fields[f];
              return (
                <div key={f} className="booking-field">
                  <label className="booking-check">
                    <input type="checkbox" checked={v.on} onChange={(e) => edit({ fields: { ...draft.fields, [f]: { on: e.target.checked, required: e.target.checked && v.required } } })} />
                    <span>{FIELD_LABELS[f]}</span>
                  </label>
                  <label className="booking-check booking-check--small">
                    <input
                      type="checkbox"
                      checked={v.on && v.required}
                      disabled={!v.on}
                      aria-label={`${FIELD_LABELS[f]} is required`}
                      onChange={(e) => edit({ fields: { ...draft.fields, [f]: { on: v.on, required: e.target.checked } } })}
                    />
                    <span aria-hidden>Required</span>
                  </label>
                </div>
              );
            })}
          </fieldset>

          <Select label="Team" value={draft.team_key} onChange={(team_key) => edit({ team_key })} options={teams.map((t) => ({ value: t.key, label: t.name }))} />
          <div className="field">
            <span className="field__label">Who replies</span>
            <Segmented label="Who replies" value={draft.reply} onChange={(reply) => edit({ reply })} options={REPLIES} />
          </div>

          <div className="field">
            <label className="field__label" htmlFor={`${id}-text`}>
              First text
            </label>
            <textarea
              id={`${id}-text`}
              className="textarea"
              rows={4}
              maxLength={320}
              dir="auto"
              value={draft.first_text}
              aria-describedby={`${id}-count`}
              onChange={(e) => {
                edit({ first_text: e.target.value });
                setHits([]);
              }}
            />
            <span id={`${id}-count`} className="field__hint booking-count">
              <span>Say STOP. You can use {'{first_name}'} and {'{practice}'}.</span>
              <span>{firstTextCount(draft.first_text)}</span>
            </span>
            {hits.length > 0 && (
              <div className="booking-hits" role="alert">
                <p>The guardrails stopped this text:</p>
                <ul>
                  {hits.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {error !== null && <Notice tone="error">{error}</Notice>}
          <div className="booking-dialog__actions">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={busy} disabled={!draftReady(draft, creating)}>
              {creating ? 'Make the form' : 'Save'}
            </Button>
          </div>
        </form>
      )}
    </Sheet>
  );
}
