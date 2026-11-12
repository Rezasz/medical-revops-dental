import type { NavRole } from '../../app/nav';
import { Link, usePathname } from '../../app/router';
import { assistantTabs, isCurrentTab } from './tabs';
import './tabs.css';

/** The Assistant pages' segmented row of links, top right of each page's header (design 19–22). */
export function AssistantTabs({ role }: { role: NavRole }) {
  const path = usePathname();
  const tabs = assistantTabs(role);
  if (tabs.length === 0) return null;
  return (
    <nav className="assistant-tabs" aria-label="AI assistant pages">
      {tabs.map((t) => (
        <Link key={t.path} to={t.path} className="assistant-tabs__tab" aria-current={isCurrentTab(t.path, path) ? 'page' : undefined}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
