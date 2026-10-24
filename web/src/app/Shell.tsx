import { BarChart3, BookOpen, ChevronLeft, Inbox, ListChecks, Settings, Users, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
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
  { to: '/reports', label: 'Reports', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export const AGENT_TABS: Tab[] = [
  { to: '/my-leads', label: 'My leads', icon: ListChecks },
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

export function Shell({ title, back, actions, tabs, children }: {
  title: string;
  /** path for the back arrow; omitted on top-level pages */
  back?: string;
  actions?: ReactNode;
  tabs: Tab[];
  children: ReactNode;
}) {
  const path = usePathname();
  return (
    <div className="shell">
      <header className="topbar">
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
      </header>
      <main className="page">{children}</main>
      <nav className="tabbar" aria-label="Main">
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
