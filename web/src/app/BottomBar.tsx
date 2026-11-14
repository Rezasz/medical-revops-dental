import { useEffect, useState } from 'react';
import { BAR_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { useSheetOpen } from '../ui/Sheet';
import { activeNavPath } from './activeNav';
import { NAV_ITEMS } from './nav';
import { BAR_ITEMS, barVisible } from './phone';
import { Link, usePathname } from './router';
import type { RouteDef } from './routes';

// Inputs that take no typing, so focusing one raises no keyboard.
const NO_TEXT = new Set(['checkbox', 'radio', 'range', 'button']);

/** Whether focus on `el` opens a keyboard: a text input, a textarea, a select or an editable element. */
export function isTypingTarget(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement) return !NO_TEXT.has(el.type);
  return el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.matches('[contenteditable]:not([contenteditable="false"])');
}

/** True while focus is in a typing target, from focusin and focusout on the document, so the bar never rides the keyboard. */
function useTyping(): boolean {
  const [typing, setTyping] = useState(() => isTypingTarget(document.activeElement));
  useEffect(() => {
    const onIn = (e: FocusEvent) => setTyping(isTypingTarget(e.target instanceof Element ? e.target : null));
    // Moving from one field to the next is a focusout then a focusin; relatedTarget is where focus went, so the bar does not flash.
    const onOut = (e: FocusEvent) => setTyping(isTypingTarget(e.relatedTarget instanceof Element ? e.relatedTarget : null));
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
    };
  }, []);
  return typing;
}

/**
 * The phone's navigation: Today, Inbox, the Assistant raised in the centre, Calls and More, the same five for both roles.
 * It draws nothing from 768 px (the sidebar is the one "Main" nav there), on a page with its own back arrow, under a
 * sheet, or while a text field has focus. The page it is on is the longest match among every nav path.
 */
export function BottomBar({ route, badges }: { route: RouteDef | null; badges: { inbox: number } }) {
  const phone = useMediaQuery(BAR_QUERY);
  const sheetOpen = useSheetOpen();
  const typing = useTyping();
  const path = usePathname();
  if (!phone || !barVisible({ route, sheetOpen, typing })) return null;
  const active = activeNavPath(path, [...NAV_ITEMS, ...BAR_ITEMS]);
  return (
    <nav className="bottom-bar" aria-label="Main">
      {BAR_ITEMS.map((item) => {
        const Icon = item.icon;
        const current = item.path === active;
        const count = item.badge === 'inbox' ? badges.inbox : 0;
        return (
          <Link key={item.path} to={item.path} className={`bottom-bar__item${item.centre ? ' bottom-bar__item--centre' : ''}`} aria-current={current ? 'page' : undefined}>
            <span className="bottom-bar__icon">
              <Icon size={item.centre ? 26 : 22} aria-hidden />
              {count > 0 && (
                <span className="nav-badge bottom-bar__badge" aria-label={`${count} waiting`}>
                  {count > 99 ? '99+' : count}
                </span>
              )}
            </span>
            <span className="bottom-bar__label">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
