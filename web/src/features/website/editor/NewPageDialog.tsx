import type { PageDetail, SitePageSummary } from '@contracts';
import { useState } from 'react';
import { Button, Field, Notice, Select, Sheet } from '../../../ui';
import { failureCode, type EditorClient } from './api';
import { NAV_LABEL_MAX, slugOf } from './editor';

const WORDS: Record<string, string> = {
  bad_label: 'Give the page a name of up to 30 characters, without < or >.',
  bad_key: 'The address can use lowercase letters, digits and hyphens, 2 to 40 characters, and no run of seven digits.',
  reserved_key: 'That address is used by the site itself. Pick another.',
  key_taken: 'Another page already has that address.',
  too_many_pages: 'A site holds at most 20 pages. Archive one first.',
  not_found: 'The page to copy is gone. Reload and try again.',
};

/** "+ New page": a name, an address, and blank or a copy of another page's draft. The new page is not served until it is published. */
export function NewPageDialog({ open, pages, client, onClose, onCreated }: {
  open: boolean;
  pages: SitePageSummary[];
  client: EditorClient;
  onClose(): void;
  onCreated(detail: PageDetail): void;
}) {
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [copyOf, setCopyOf] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setLabel('');
    setKey('');
    setKeyEdited(false);
    setCopyOf('');
    setError(null);
  };
  const close = () => {
    reset();
    onClose();
  };
  const ready = label.trim().length > 0 && key.length >= 2;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const detail = await client.createPage({ nav_label: label.trim(), key, ...(copyOf === '' ? {} : { copy_of: Number(copyOf) }) });
      reset();
      onCreated(detail);
    } catch (err) {
      const code = failureCode(err);
      console.warn('website page create failed', code);
      setError(WORDS[code] ?? "Couldn't make the page. Check the name and the address.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} title="New page" onClose={close}>
      <form
        className="editor-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) void create();
        }}
      >
        <Field
          label="Name in the menu"
          value={label}
          maxLength={NAV_LABEL_MAX}
          onChange={(v) => {
            setLabel(v);
            if (!keyEdited) setKey(slugOf(v));
          }}
        />
        <Field
          label="Address"
          value={key}
          hint={`Shown as /${key || 'address'}`}
          onChange={(v) => {
            setKey(v.toLowerCase());
            setKeyEdited(true);
          }}
          autoComplete="off"
        />
        <Select label="Start from" value={copyOf} onChange={setCopyOf} options={[{ value: '', label: 'A blank page' }, ...pages.map((p) => ({ value: String(p.id), label: `A copy of ${p.nav_label}` }))]} />
        <p className="muted small">The new page is a draft. It is not on the site until you publish it.</p>
        {error !== null && <Notice tone="error">{error}</Notice>}
        <div className="btn-row editor-confirm__row">
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button busy={busy} disabled={!ready} onClick={() => void create()}>
            Create page
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
