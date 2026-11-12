import { NAV_ITEMS, type NavRole } from '../../app/nav';

/** The Assistant pages' tabs: the role's assistant-section nav items, in nav order, so a page added to the nav shows here. */
export function assistantTabs(role: NavRole): { path: string; label: string }[] {
  return NAV_ITEMS.filter((i) => i.section === 'assistant' && i.roles.includes(role)).map((i) => ({ path: i.path, label: i.label }));
}

/** A tab is current on its own path and on any path below it, at a segment boundary: `/assistant/scenariosx` is not below `/assistant/scenarios`. */
export function isCurrentTab(tabPath: string, path: string): boolean {
  return path === tabPath || path.startsWith(`${tabPath}/`);
}
