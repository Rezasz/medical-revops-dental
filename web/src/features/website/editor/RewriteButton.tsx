import type { RewriteStyle } from '@contracts';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Menu } from '../../../ui';
import type { EditorClient } from './api';
import { rewriteFailure } from './editor';

/** What every field's rewrite needs from the editor around it. */
export interface RewriteDeps {
  client: EditorClient;
  pageId: number;
  /** saves what is unsaved first (the server finds the field in the saved draft); false when it could not */
  flush(): Promise<boolean>;
  /** a 503 came back: every button says so until the page is reloaded */
  noModel: boolean;
  onNoModel(): void;
  /** the rewritten text, for the field to take as an unsaved change */
  onApply(sectionId: string, field: string, text: string): void;
}

export const REWRITE_STYLES: { style: RewriteStyle; label: string }[] = [
  { style: 'clearer', label: 'Clearer' },
  { style: 'warmer', label: 'Warmer' },
  { style: 'shorter', label: 'Shorter' },
  { style: 'spanish', label: 'Spanish' },
];

export interface Rewrite {
  busy: boolean;
  /** why the last try failed, or why the button is off, as a sentence */
  message: string | null;
  disabled: boolean;
  run(style: RewriteStyle): void;
}

/** One field's rewrite: the state of its button and what it says. `deps` null means the field has no rewrite. */
export function useRewrite(deps: RewriteDeps | null, sectionId: string, field: string, value: string, off: boolean): Rewrite | null {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (deps === null) return null;
  const noModel = deps.noModel;
  const run = (style: RewriteStyle) => {
    setBusy(true);
    setFailed(null);
    void (async () => {
      try {
        if (!(await deps.flush())) {
          setFailed('Fix the page first, then try again.');
          return;
        }
        const out = await deps.client.rewrite({ page_id: deps.pageId, section_id: sectionId, field, text: value, style });
        if (out.ok) {
          deps.onApply(sectionId, field, out.text);
          return;
        }
        if (out.status === 503) deps.onNoModel();
        // The console carries the code and nothing else.
        console.warn('website rewrite refused', out.status, out.code);
        setFailed(rewriteFailure(out));
      } finally {
        setBusy(false);
      }
    })();
  };
  return { busy, message: off ? null : noModel ? rewriteFailure({ status: 503, code: 'no_model', keys: [] }) : failed, disabled: off || noModel || value.trim() === '', run };
}

/** "AI rewrite" with its four styles. */
export function RewriteButton({ rw, label }: { rw: Rewrite; label: string }) {
  return (
    <Menu
      small
      variant="ghost"
      align="end"
      busy={rw.busy}
      disabled={rw.disabled}
      title={rw.disabled ? (rw.message ?? 'Write something first') : undefined}
      label={
        <>
          <Sparkles size={13} aria-hidden />
          <span aria-hidden>{rw.busy ? 'Rewriting…' : 'AI rewrite'}</span>
          <span className="sr-only">{`AI rewrite of ${label}`}</span>
        </>
      }
      items={REWRITE_STYLES.map((s) => ({ key: s.style, label: s.label, onSelect: () => rw.run(s.style) }))}
    />
  );
}
