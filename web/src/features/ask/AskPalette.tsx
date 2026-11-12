import { CornerDownLeft, Search, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SearchGroup } from '@contracts';
import { navigate } from '../../app/router';
import type { NavRole } from '../../app/nav';
import { api } from '../../lib/api';
import { Thread } from './Conversation';
import { buildRows, CLOSED, createDebouncer, latestOnly, PALETTE_DEBOUNCE_MS, searchable, stepPalette, typed, type PaletteRow, type PaletteState } from './model';
import { useAsk } from './useAsk';
import './ask.css';

// The sidebar's field asks the one mounted palette to open, without the Shell holding its state.
const openers = new Set<() => void>();
export function openAskPalette(): void {
  openers.forEach((fn) => fn());
}

/** ⌘K: search as you type (no model) and ask. Mounted once, in the Shell. */
export function AskPalette({ role }: { role: NavRole }) {
  const [state, setState] = useState<PaletteState>(CLOSED);
  const [groups, setGroups] = useState<SearchGroup[]>([]);
  const [searchFailed, setSearchFailed] = useState(false);
  // After an Ask row is chosen the thread shows instead of the results, until the next keystroke.
  const [thread, setThread] = useState(false);
  const ask = useAsk();
  const { send, reset } = ask;
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const debounce = useMemo(() => createDebouncer(PALETTE_DEBOUNCE_MS), []);
  const latest = useMemo(() => latestOnly(), []);

  const { sections, flat } = useMemo(() => buildRows(state.query, groups, role), [state.query, groups, role]);
  const live = useRef({ state, count: flat.length, flat, thread });
  live.current = { state, count: flat.length, flat, thread };

  const close = useCallback(
    (restore: boolean) => {
      debounce.cancel();
      latest.cancel();
      setState(CLOSED);
      setGroups([]);
      setSearchFailed(false);
      setThread(false);
      reset();
      // The page is inert until the palette has closed, so focus goes back in the effect below, not here.
      restoreFocus.current = restore;
    },
    [reset, debounce, latest],
  );

  const choose = useCallback(
    (row: PaletteRow) => {
      if (row.kind === 'ask' && row.question !== null) {
        setThread(true);
        void send(row.question);
      } else if (row.href) {
        close(false);
        navigate(row.href);
      }
    },
    [send, close],
  );

  const show = useCallback(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setState({ ...CLOSED, open: true });
  }, []);
  useEffect(() => {
    openers.add(show);
    return () => {
      openers.delete(show);
    };
  }, [show]);

  // Keys: ⌘K anywhere, and the palette's own while it is open (the pure rules are in model.ts).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing) return;
      const now = live.current;
      const shortcut = e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey);
      // Keys other than the shortcut and Escape belong to the search field only: a link in an answer keeps its Enter.
      if (now.state.open && !shortcut && e.key !== 'Escape' && e.target !== input.current) return;
      // With the answer showing, Enter would ask the same question again.
      if (now.thread && e.key === 'Enter') return;
      const step = stepPalette(now.state, now.count, e);
      if (step.prevent) e.preventDefault();
      if (!now.state.open && step.state.open) {
        show();
        return;
      }
      if (now.state.open && !step.state.open) {
        close(step.effect.type === 'focus_opener');
        return;
      }
      setState(step.state);
      if (step.effect.type === 'choose') {
        const row = now.flat[step.effect.index];
        if (row) choose(row);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [choose, close, show]);

  // The page behind is inert while the palette is open, and the field takes focus; closing hands it back to the opener.
  useEffect(() => {
    if (!state.open) {
      if (restoreFocus.current) opener.current?.focus();
      restoreFocus.current = false;
      return;
    }
    const root = document.getElementById('root');
    if (root) root.inert = true;
    input.current?.focus();
    return () => {
      if (root) root.inert = false;
    };
  }, [state.open]);

  const onType = (query: string): void => {
    setState((s) => typed(s, query));
    setThread(false);
    if (!searchable(query)) {
      debounce.cancel();
      latest.cancel();
      setGroups([]);
      setSearchFailed(false);
      return;
    }
    debounce.call(() => {
      const seq = latest.next();
      api('GET /api/ask/search', { query: { q: query.trim() } })
        .then((res) => {
          if (!latest.isCurrent(seq)) return;
          setGroups(res.groups);
          setSearchFailed(false);
        })
        .catch(() => {
          if (!latest.isCurrent(seq)) return;
          setGroups([]);
          setSearchFailed(true);
        });
    });
  };

  if (!state.open) return null;
  let index = -1;
  return createPortal(
    <div className="ask-pal">
      <button type="button" className="ask-pal__backdrop" aria-label="Close" tabIndex={-1} onClick={() => close(true)} />
      <div className="ask-pal__box" role="dialog" aria-modal="true" aria-label="Ask AI or search">
        <div className="ask-pal__bar">
          <Search size={18} aria-hidden />
          <input
            ref={input}
            className="ask-pal__input"
            role="combobox"
            aria-expanded="true"
            aria-controls="ask-pal-list"
            aria-activedescendant={flat[state.active] ? `ask-row-${state.active}` : undefined}
            value={state.query}
            placeholder="Ask AI or search…"
            aria-label="Ask AI or search"
            maxLength={500}
            onChange={(e) => onType(e.target.value)}
          />
          <kbd className="ask-kbd">Esc</kbd>
        </div>
        {thread ? (
          <div className="ask-pal__body">
            <Thread ask={ask} onNavigate={() => close(false)} />
          </div>
        ) : (
          <div className="ask-pal__body" id="ask-pal-list" role="listbox" aria-label="Results">
            {sections.map((section) => (
              <div key={section.key} className="ask-pal__group">
                {section.label && <div className="ask-pal__label">{section.label}</div>}
                {section.rows.map((row) => {
                  index += 1;
                  const i = index;
                  return (
                    <div
                      key={row.key}
                      id={`ask-row-${i}`}
                      role="option"
                      aria-selected={i === state.active}
                      className={`ask-opt ${i === state.active ? 'ask-opt--active' : ''}`}
                      onMouseMove={() => i !== state.active && setState((s) => ({ ...s, active: i }))}
                      onClick={() => choose(row)}
                    >
                      {row.kind === 'ask' && <Sparkles size={16} aria-hidden />}
                      <span className="ask-opt__title">{row.title}</span>
                      {row.sub && <span className="ask-opt__sub">{row.sub}</span>}
                      {i === state.active && <CornerDownLeft size={14} aria-hidden className="ask-opt__enter" />}
                    </div>
                  );
                })}
              </div>
            ))}
            {searchFailed && <p className="ask-pal__note">Search could not load. Pages and asking still work.</p>}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
