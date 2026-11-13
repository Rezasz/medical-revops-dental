import type { SiteTheme } from '@contracts';
import { useState, type CSSProperties } from 'react';
import { Button, Notice, Segmented, Sheet } from '../../../ui';
import { failureCode, type EditorClient } from './api';
import { textOnColour } from './editor';

const FONTS: { value: SiteTheme['font']; label: string }[] = [
  { value: 'sans', label: 'Sans' },
  { value: 'serif', label: 'Serif' },
  { value: 'rounded', label: 'Rounded' },
];
const MARKS: { value: SiteTheme['mark']; label: string }[] = [
  { value: 'tooth', label: 'Tooth' },
  { value: 'smile', label: 'Smile' },
  { value: 'leaf', label: 'Leaf' },
  { value: 'none', label: 'None' },
];
const HEX = /^#[0-9a-fA-F]{6}$/;

/** One colour: the browser's picker beside a hex box, both writing the same value. A half-typed box leaves the picker on `fallback`, the saved colour. */
function ColourField({ label, value, fallback, onChange, disabled }: { label: string; value: string; fallback: string; onChange(v: string): void; disabled: boolean }) {
  return (
    <div className="field editor-colour">
      <span className="field__label">{label}</span>
      <span className="editor-colour__row">
        <input type="color" className="editor-colour__pick" aria-label={`${label} colour`} value={HEX.test(value) ? value : fallback} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
        <input className="input editor-colour__hex" aria-label={`${label} as #rrggbb`} value={value} maxLength={7} disabled={disabled} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
      </span>
    </div>
  );
}

/**
 * The look as the site will draw it, live: a band in the primary colour with its text and an accent button, and each
 * colour as a swatch with the text it gets (black or white, whichever reads better). Nothing here judges a pair; a half
 * typed colour keeps the last whole one on show.
 */
function LookPreview({ draft, saved }: { draft: SiteTheme; saved: SiteTheme }) {
  const primary = HEX.test(draft.primary) ? draft.primary : saved.primary;
  const accent = HEX.test(draft.accent) ? draft.accent : saved.accent;
  const style = { '--look-primary': primary, '--look-on-primary': textOnColour(primary), '--look-accent': accent, '--look-on-accent': textOnColour(accent) } as CSSProperties;
  return (
    <div className="editor-look" style={style} data-testid="look-preview">
      <div className="editor-look__band">
        <span className="editor-look__headline">Gentle dental care in Phoenix</span>
        <span className="editor-look__button">Book a visit</span>
      </div>
      <div className="editor-look__swatches">
        <span className="editor-look__swatch editor-look__swatch--primary">
          <strong>Aa</strong> Primary · {textOnColour(primary)} text
        </span>
        <span className="editor-look__swatch editor-look__swatch--accent">
          <strong>Aa</strong> Accent · {textOnColour(accent)} text
        </span>
      </div>
    </div>
  );
}

/** "Site look": the two colours, the font and the mark. Saved as a settings change; the preview reloads after it. */
export function ThemeDialog({ open, theme, client, readOnly, onClose, onSaved }: {
  open: boolean;
  theme: SiteTheme;
  client: EditorClient;
  readOnly: boolean;
  onClose(): void;
  onSaved(theme: SiteTheme): void;
}) {
  const [draft, setDraft] = useState<SiteTheme>(theme);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = HEX.test(draft.primary) && HEX.test(draft.accent);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await client.saveTheme(draft));
    } catch (err) {
      console.warn('website theme save failed', failureCode(err));
      setError("Couldn't save the look. Check both colours.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} title="Site look" onClose={onClose}>
      <div className="editor-form">
        {readOnly && <Notice>Only an admin can edit the website.</Notice>}
        <div className="editor-colours">
          <ColourField label="Primary" value={draft.primary} fallback={theme.primary} disabled={readOnly} onChange={(primary) => setDraft({ ...draft, primary })} />
          <ColourField label="Accent" value={draft.accent} fallback={theme.accent} disabled={readOnly} onChange={(accent) => setDraft({ ...draft, accent })} />
        </div>
        <LookPreview draft={draft} saved={theme} />
        <div className="field">
          <span className="field__label">Font</span>
          <Segmented label="Font" value={draft.font} options={FONTS} onChange={(font) => !readOnly && setDraft({ ...draft, font })} />
        </div>
        <div className="field">
          <span className="field__label">Mark</span>
          <Segmented label="Mark" value={draft.mark} options={MARKS} onChange={(mark) => !readOnly && setDraft({ ...draft, mark })} />
        </div>
        {error !== null && <Notice tone="error">{error}</Notice>}
        <div className="btn-row editor-confirm__row">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} disabled={readOnly || !valid} onClick={() => void save()}>
            Save look
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
