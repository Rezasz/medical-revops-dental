import { ChevronLeft, Menu, Search } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AskPalette, openAskPalette } from '../features/ask/AskPalette';
import { SetupProgressCard } from '../features/setup/SidebarCard';
import { initials } from '../lib/format';
import { BAR_QUERY, SIDEBAR_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { DeskOnly } from '../ui/DeskOnly';
import { activeNavPath } from './activeNav';
import { PRACTICE_NAME, PRODUCT_NAME } from './brand';
import { BrandMark } from './BrandMark';
import { BottomBar } from './BottomBar';
import { drawerAfterWidthChange } from './drawer';
import { navFor, type NavRole } from './nav';
import { OfflineBanner } from './OfflineBanner';
import { barVisible, DESK_ONLY_WHAT, PHONE_TREATMENT } from './phone';
import { Link, navigate, usePathname } from './router';
import type { RouteDef } from './routes';
import { useTheme } from './theme';

// The kit's wordmark: "Medical" in the text colour, "RevOps" in the accent. The space stays with the first word.
const SPLIT = PRODUCT_NAME.indexOf(' ') + 1;
const wordmark = { lead: PRODUCT_NAME.slice(0, SPLIT), accent: PRODUCT_NAME.slice(SPLIT) };

const TopbarSlot = createContext<HTMLElement | null>(null);
const InlineTopbar = createContext(false);

/** Renders its children inside the top bar, under the title row (a list's search, a record's name). */
export function TopbarExtra({ children }: { children: ReactNode }) {
  const slot = useContext(TopbarSlot);
  const inline = useContext(InlineTopbar);
  if (inline) return <div className="topbar-inline">{children}</div>;
  return slot ? createPortal(children, slot) : null;
}

/** On the desktop split view a record's header sits on top of its own column, not in the shared top bar. */
export function TopbarInline({ children }: { children: ReactNode }) {
  return <InlineTopbar.Provider value={true}>{children}</InlineTopbar.Provider>;
}

export interface ShellUser {
  name: string;
  /** shown under the name, e.g. "Admin" */
  roleLabel: string;
  role: NavRole;
}

export function Shell({ title, back, actions, user, badges, route, children }: {
  title: string;
  /** path for the back arrow; omitted on top-level pages */
  back?: string;
  actions?: ReactNode;
  user: ShellUser;
  /** counts for items that declare a `badge` (GET /api/badge feeds `inbox`) */
  badges: { inbox: number };
  /** the matched route: its phone treatment picks the bar and the desk-only note */
  route?: RouteDef | null;
  children: ReactNode;
}) {
  const path = usePathname();
  const wide = useMediaQuery(SIDEBAR_QUERY);
  const { theme, toggle } = useTheme();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [opened, setOpened] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  // At 1024px and up the sidebar is always there; the drawer state only matters below it.
  const open = opened && !wide;
  // Reaching the sidebar width closes the drawer for good, so narrowing again does not bring it back open.
  useEffect(() => {
    setOpened((o) => drawerAfterWidthChange(o, wide));
  }, [wide]);

  // Focus goes back to the menu button once the page behind the drawer is no longer inert.
  const restoreFocus = useRef(false);
  const close = useCallback((restore: boolean) => {
    restoreFocus.current = restore;
    setOpened(false);
  }, []);
  useEffect(() => {
    if (open || !restoreFocus.current) return;
    restoreFocus.current = false;
    menuRef.current?.focus();
  }, [open]);

  // Navigating closes the drawer.
  const lastPath = useRef(path);
  useEffect(() => {
    if (lastPath.current === path) return;
    lastPath.current = path;
    if (opened) close(true);
  }, [path, opened, close]);

  useEffect(() => {
    if (!open) return;
    const sidebar = sidebarRef.current;
    (sidebar?.querySelector<HTMLElement>('a[aria-current="page"]') ?? sidebar?.querySelector<HTMLElement>('a'))?.focus();
    document.body.classList.add('drawer-open');
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(true);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('drawer-open');
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  const groups = navFor(user.role);
  const activePath = activeNavPath(path, groups.flatMap((g) => g.items));
  const phone = useMediaQuery(BAR_QUERY);
  // The page keeps the bar's slot on every page that has a bar, even while a sheet or the keyboard hides it, so the
  // layout does not jump under them.
  const barSlot = phone && barVisible({ route: route ?? null, sheetOpen: false, typing: false });
  const pattern = route?.pattern;
  const body = pattern && PHONE_TREATMENT[pattern] === 'desk_only' ? <DeskOnly what={DESK_ONLY_WHAT[pattern] ?? 'this page'}>{children}</DeskOnly> : children;
  return (
    <div className={`shell${barSlot ? ' shell--bar' : ''}`}>
      <header className="topbar" inert={open}>
        <div className="topbar__row">
          <button ref={menuRef} className="topbar__menu" aria-label="Open menu" aria-expanded={open} aria-controls="sidebar" onClick={() => setOpened(true)}>
            <Menu size={20} />
          </button>
          {back ? (
            <button className="topbar__back" aria-label="Back" onClick={() => (window.history.length > 1 ? window.history.back() : navigate(back))}>
              <ChevronLeft size={24} />
            </button>
          ) : (
            <span className="topbar__mark">
              <BrandMark size={30} />
            </span>
          )}
          <div className="topbar__titles">
            <span className="topbar__title">{title}</span>
          </div>
          {actions && <div className="topbar__actions">{actions}</div>}
        </div>
        <div className="topbar__extra" ref={setSlot} />
      </header>
      <OfflineBanner />
      <TopbarSlot.Provider value={slot}>
        <main className="page" inert={open}>
          {body}
        </main>
      </TopbarSlot.Provider>
      {open && <button className="drawer-backdrop" aria-label="Close menu" tabIndex={-1} onClick={() => close(true)} />}
      <aside id="sidebar" ref={sidebarRef} className={`sidebar ${open ? 'sidebar--open' : ''}`}>
        <div className="sidebar__brand">
          <BrandMark size={34} />
          <span className="sidebar__names">
            <span className="sidebar__product">
              {wordmark.lead}
              <span className="sidebar__product-accent">{wordmark.accent}</span>
            </span>
            <span className="sidebar__practice">{PRACTICE_NAME}</span>
          </span>
        </div>
        <button type="button" className="ask-field" onClick={openAskPalette}>
          <Search size={16} aria-hidden />
          <span className="ask-field__label">Ask AI or search…</span>
          <kbd className="ask-kbd">⌘K</kbd>
        </button>
        <nav aria-label="Main">
          {groups.map(({ section, items }) => (
            <div key={section.id}>
              <div className="sidebar__label">{section.label}</div>
              <div className="sidebar__nav">
                {items.map((item) => {
                  const active = item.path === activePath;
                  const count = item.badge === 'inbox' ? badges.inbox : 0;
                  return (
                    <Link key={item.path} to={item.path} className={`nav-item ${active ? 'nav-item--active' : ''}`} aria-current={active ? 'page' : undefined}>
                      <span className="nav-item__label">{item.label}</span>
                      {count > 0 && (
                        <span className="nav-badge" aria-label={`${count} waiting`}>
                          {count > 99 ? '99+' : count}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
        {user.role === 'admin' && <SetupProgressCard />}
        <div className="sidebar__user">
          <span className="avatar sidebar__avatar" aria-hidden>
            {initials(user.name)}
          </span>
          <span className="sidebar__who">
            <span className="sidebar__name">{user.name}</span>
            <span className="sidebar__role">{user.roleLabel}</span>
          </span>
          <button className="theme-switch" onClick={toggle} aria-label={`Switch to the ${theme === 'dark' ? 'light' : 'dark'} theme`}>
            {theme === 'dark' ? 'LIGHT' : 'DARK'}
          </button>
        </div>
      </aside>
      <BottomBar route={route ?? null} badges={badges} />
      <AskPalette role={user.role} />
    </div>
  );
}
