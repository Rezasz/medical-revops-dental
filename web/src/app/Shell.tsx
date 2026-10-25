import { BarChart3, BookOpen, Building2, ChevronLeft, Inbox, ListChecks, Settings, Users, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, navigate, usePathname } from './router';

interface Tab {
  to: string;
  label: string;
  icon: LucideIcon;
}

export const ADMIN_TABS: Tab[] = [
  { to: '/leads', label: 'Leads', icon: Inbox },
  { to: '/agents', label: 'Agents', icon: Users },
  { to: '/playbooks', label: 'Playbooks', icon: BookOpen },
  { to: '/inventory', label: 'Inventory', icon: Building2 },
  { to: '/reports', label: 'Reports', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export const AGENT_TABS: Tab[] = [
  { to: '/my-leads', label: 'My leads', icon: ListChecks },
  { to: '/inventory', label: 'Inventory', icon: Building2 },
  { to: '/settings', label: 'Settings', icon: Settings },
];

/** The crest in a white circle with a gold ring; a "P" monogram until crest.png is supplied. */
export function Crest() {
  const [failed, setFailed] = useState(false);
  return (
    <span className="topbar__crest">
      {failed ? <span className="monogram">P</span> : <img src="/crest.png" alt="" onError={() => setFailed(true)} />}
    </span>
  );
}

const TopbarSlot = createContext<HTMLElement | null>(null);
const InlineTopbar = createContext(false);

/** Renders its children inside the navy top bar, under the title row (search on Leads, the lead's name on a lead). */
export function TopbarExtra({ children }: { children: ReactNode }) {
  const slot = useContext(TopbarSlot);
  const inline = useContext(InlineTopbar);
  if (inline) return <div className="topbar-inline">{children}</div>;
  return slot ? createPortal(children, slot) : null;
}

/** On the desktop split view the lead's header sits on top of its own column, not in the shared top bar. */
export function TopbarInline({ children }: { children: ReactNode }) {
  return <InlineTopbar.Provider value={true}>{children}</InlineTopbar.Provider>;
}

export function Shell({ title, back, actions, tabs, children }: {
  title: string;
  /** path for the back arrow; omitted on top-level pages */
  back?: string;
  actions?: ReactNode;
  tabs: Tab[];
  children: ReactNode;
}) {
  const path = usePathname();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar__row">
          {back ? (
            <button className="topbar__back" aria-label="Back" onClick={() => (window.history.length > 1 ? window.history.back() : navigate(back))}>
              <ChevronLeft size={24} />
            </button>
          ) : (
            <Crest />
          )}
          <div className="topbar__titles">
            <span className="topbar__brand">PRIMA LUXURY</span>
            <span className="topbar__title">{title}</span>
          </div>
          {actions && <div className="topbar__actions">{actions}</div>}
        </div>
        <div className="topbar__extra" ref={setSlot} />
      </header>
      <TopbarSlot.Provider value={slot}>
        <main className="page">{children}</main>
      </TopbarSlot.Provider>
      <nav className="tabbar" aria-label="Main">
        {/* Shown only as the desktop sidebar's header. */}
        <div className="tabbar__brand" aria-hidden>
          <Crest />
          <span className="topbar__titles">
            <span className="topbar__brand">PRIMA LUXURY</span>
            <span className="tabbar__app">Lead Desk</span>
          </span>
        </div>
        <div className="tabbar__inner">
          {tabs.map((t) => {
            const active = path === t.to || path.startsWith(`${t.to}/`);
            return (
              <Link key={t.to} to={t.to} className={`tab ${active ? 'tab--active' : ''}`} aria-current={active ? 'page' : undefined}>
                <t.icon size={22} strokeWidth={active ? 2.4 : 1.8} />
                {t.label}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
