import { CornerDownLeft, Search, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SearchGroup } from '@contracts';
import { navigate } from '../../app/router';
import type { NavRole } from '../../app/nav';
import { useSession } from '../../app/session';
import { api } from '../../lib/api';
import { AssistantHead, Conversation, Thread } from './Conversation';
import { buildRows, CLOSED, createDebouncer, greetingText, latestOnly, PALETTE_DEBOUNCE_MS, searchable, stepPalette, typed, type PaletteRow, type PaletteState } from './model';
import { containerFor, DOCK_QUERY, focusAfterClose, navigateEffect, PANEL_PX, pageInert, panelKey, usesPaletteKeys } from './panel-model';
import { useAsk } from './useAsk';
import './ask.css';

// The sidebar's field asks the one mounted palette to open, without the Shell holding its state.
const openers = new Set<() => void>();
export function openAskPalette(): void {
  openers.forEach((fn) => fn());
}

const wideNow = (): boolean => window.matchMedia(DOCK_QUERY).matches;

/**
 * ⌘K: search as you type (no model) and ask. Mounted once, in the Shell. Searching shows in the modal palette box; an
 * ask docks as a right-side panel from 1024 px wide, and stays in the box below that (the rules are in panel-model.ts).
 */
export function AskPalette({ role }: { role: NavRole }) {
  const { me } = useSession();
  const [state, setState] = useState<PaletteState>(CLOSED);
  const [groups, setGroups] = useState<SearchGroup[]>([]);
  const [searchFailed, setSearchFailed] = useState(false);
  // After an Ask row is chosen the thread shows instead of the results, until the next keystroke.
  const [thread, setThread] = useState(false);
  // Read when the ask starts and on the media query's change event, so a conversation moves between containers.
  const [wide, setWide] = useState(wideNow);
  const ask = useAsk();
  const { send, reset } = ask;
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const panelInput = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const debounce = useMemo(() => createDebouncer(PALETTE_DEBOUNCE_MS), []);
  const latest = useMemo(() => latestOnly(), []);

  const { sections, flat } = useMemo(() => buildRows(state.query, groups, role), [state.query, groups, role]);
  const mode = state.open ? containerFor(thread, wide) : null;
  const live = useRef({ state, count: flat.length, flat, thread, mode });
  live.current = { state, count: flat.length, flat, thread, mode };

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
        setWide(wideNow());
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
    // Docked, the panel is already the conversation: focus its input, and keep the thread and the first opener.
    if (live.current.mode === 'docked') {
      panelInput.current?.focus();
      return;
    }
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setState({ ...CLOSED, open: true });
  }, []);
  useEffect(() => {
    const query = window.matchMedia(DOCK_QUERY);
    const onChange = (e: MediaQueryListEvent): void => setWide(e.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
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
      // Docked, the panel owns only Escape from inside it and ⌘K; every other key stays the page's.
      if (now.mode !== null && !usesPaletteKeys(now.mode)) {
        const action = panelKey(now.mode, e, panel.current?.contains(document.activeElement) === true);
        if (action === 'none') return;
        e.preventDefault();
        if (action === 'close') close(true);
        else panelInput.current?.focus();
        return;
      }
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

  // Search and the box's thread make the page behind inert and put focus in the search field. Docked, the page stays
  // live and focus goes to the panel's input. (The cleanup runs before the focus return below.)
  useEffect(() => {
    if (mode === null) return;
    const root = document.getElementById('root');
    const inert = pageInert(mode);
    if (inert && root) root.inert = true;
    (mode === 'docked' ? panelInput : input).current?.focus();
    return () => {
      if (inert && root) root.inert = false;
    };
  }, [mode]);

  // Closing hands focus back to the opener, or to the sidebar's field once the opener has left the page.
  useEffect(() => {
    if (state.open) return;
    if (restoreFocus.current) {
      const from = opener.current;
      const target = focusAfterClose(from !== null && from.isConnected) === 'opener' ? from : document.querySelector<HTMLElement>('.ask-field');
      target?.focus();
    }
    restoreFocus.current = false;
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
  const afterLink = (): void => {
    if (mode !== null && navigateEffect(mode) === 'close') close(false);
  };
  if (mode === 'docked') {
    return (
      <aside ref={panel} className="ask-dock" aria-label="AI Assistant" style={{ width: PANEL_PX }}>
        <AssistantHead level={2} onClose={() => close(true)} />
        <Conversation ask={ask} greeting={greetingText(me?.name ?? '')} onNavigate={afterLink} inputRef={panelInput} />
      </aside>
    );
  }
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
            <Thread ask={ask} onNavigate={afterLink} />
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
