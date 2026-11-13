import { useEffect, useRef, useState } from 'react';
import { ApiError, errorMessage } from '../../../lib/api';
import { Button, Field } from '../../../ui';
import type { BookingClient, BookingSettings } from './api';
import { copyNote, originsFromText, originsProblem } from './model';

/**
 * The embed (PM consult 49, ruling 3): the server's snippet in a mono box with Copy, and the sites allowed to frame the
 * booking and form pages. A writer edits the sites; the server checks each and its 400 shows beside the field.
 */
export function EmbedCard({ settings, write, client, onSaved }: { settings: BookingSettings; write: boolean; client: BookingClient; onSaved(): Promise<void> }) {
  const code = useRef<HTMLElement>(null);
  const [note, setNote] = useState<string | null>(null);
  const saved = settings.embed_origins.join('\n');
  // null: the field shows what the server holds.
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setNote(null), [settings.embed_snippet]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(settings.embed_snippet);
      setNote(copyNote(true));
    } catch {
      // No clipboard (an insecure page, or refused): select the text for the keyboard instead.
      const el = code.current;
      const selection = window.getSelection();
      if (el && selection) {
        const range = document.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setNote(copyNote(false));
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.saveOrigins(originsFromText(draft ?? saved));
      setDraft(null);
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? originsProblem(err.message) : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="booking-section booking-embed">
      <h3 className="booking-section__title">Put booking on another site</h3>
      <p className="booking-card__sub">Paste this before the closing body tag of a page on your site.</p>
      <div className="booking-snippet">
        <pre className="booking-snippet__box">
          <code ref={code}>{settings.embed_snippet}</code>
        </pre>
        <Button variant="secondary" small onClick={() => void copy()}>
          Copy
        </Button>
      </div>
      {note !== null && (
        <p className="booking-snippet__note" aria-live="polite">
          {note}
        </p>
      )}
      {write ? (
        <div className="booking-sites">
          <Field
            label="Allowed sites"
            multiline
            rows={3}
            value={draft ?? saved}
            onChange={(v) => {
              setDraft(v);
              setError(null);
            }}
            placeholder="https://www.example.com"
            error={error}
            hint="One https address per line, at most 10. Only these sites may show the booking and form pages."
          />
          <Button variant="secondary" small busy={busy} disabled={draft === null || draft === saved} onClick={() => void save()}>
            Save sites
          </Button>
        </div>
      ) : (
        <div className="booking-sites">
          <p className="booking-section__label">Allowed sites</p>
          {settings.embed_origins.length === 0 ? (
            <p className="booking-row__meta">None yet. An admin can add them.</p>
          ) : (
            <ul className="booking-sites__list">
              {settings.embed_origins.map((o) => (
                <li key={o}>{o}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
