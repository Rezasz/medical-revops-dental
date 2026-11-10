/**
 * The nav path that is current for a pathname, or null when none is: the item whose path is the longest match, where a
 * match is the path itself or a path below it (`/leads/42` is under `/leads`). The longest wins so that a nav item
 * nested under another (`/settings/schedule` under `/settings`) is the only one lit on its own page.
 */
export function activeNavPath(path: string, items: readonly { path: string }[]): string | null {
  let best: string | null = null;
  for (const item of items) {
    const matches = path === item.path || path.startsWith(`${item.path}/`);
    if (matches && (best === null || item.path.length > best.length)) best = item.path;
  }
  return best;
}
