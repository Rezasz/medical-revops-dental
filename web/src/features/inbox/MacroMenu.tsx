import type { InboxItem, Macro } from '@contracts';
import { Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Button, Empty, Field, Notice, Sheet, Spinner } from '../../ui';
import { bodyPreview } from '../inbox-settings/model';
import { filterMacros, macroApplyError } from './macro-model';
import './macros.css';

type Applied = { item: InboxItem; reply: string | null };

/** The searchable list in the sheet: choosing a macro applies it to the conversation. */
function MacroList({ conversationId, onApplied }: { conversationId: number; onApplied: (result: Applied) => void }) {
  const [macros, setMacros] = useState<Macro[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api('GET /api/macros').then(
      (res) => live && setMacros(res.macros),
      (err) => live && setLoadError(errorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  const apply = async (macro: Macro) => {
    if (busyId !== null) return;
    setBusyId(macro.id);
    setError(null);
    try {
      onApplied(await api('POST /api/inbox/:id/macros/:macroId', { params: { id: String(conversationId), macroId: String(macro.id) } }));
    } catch (err) {
      setError(macroApplyError(err));
      setBusyId(null);
    }
  };

  const shown = filterMacros(macros ?? [], query);
  return (
    <div className="ib-macros">
      <Field label="Search macros" hideLabel type="search" placeholder="Search macros" autoComplete="off" value={query} onChange={setQuery} />
      {loadError && <Notice tone="error">{loadError}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {!macros && !loadError && <Spinner />}
      {macros && macros.length === 0 && <Empty>No macros yet. An admin adds them in Inbox settings.</Empty>}
      {macros && macros.length > 0 && shown.length === 0 && <Empty>No macro matches.</Empty>}
      {shown.length > 0 && (
        <ul className="ib-macro-list" aria-label="Macros">
          {shown.map((m) => (
            <li key={m.id}>
              <button type="button" className="ib-macro-item" disabled={busyId !== null} aria-busy={busyId === m.id} onClick={() => void apply(m)}>
                <span className="ib-macro-item__title">{m.title}</span>
                {m.body !== '' && <span className="ib-macro-item__preview">{bodyPreview(m.body, 110)}</span>}
                <span className="ib-macro-item__meta muted small">
                  {[m.body !== '' ? 'Reply' : null, m.actions.length > 0 ? `${m.actions.length} ${m.actions.length === 1 ? 'action' : 'actions'}` : null].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The composer's Macros button and its menu. Choosing a macro runs its actions at once and hands back the reply to put
 * in the composer: the macro sends nothing, so a send still goes through the reply route and the gate.
 */
export function MacroMenu({ conversationId, onApplied }: { conversationId: number; onApplied: (result: Applied) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button small variant="ghost" className="ib-macro-btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Zap size={14} aria-hidden /> Macros
      </Button>
      <Sheet open={open} title="Macros" onClose={() => setOpen(false)}>
        <MacroList
          conversationId={conversationId}
          onApplied={(result) => {
            setOpen(false);
            onApplied(result);
          }}
        />
      </Sheet>
    </>
  );
}
