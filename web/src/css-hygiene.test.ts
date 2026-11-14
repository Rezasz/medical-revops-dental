import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const WEB = join(SRC, '..');
const SCREENS_FILE = join(WEB, '..', 'tests', 'visual', 'screens.mjs');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** The rules of a stylesheet, comments gone: each `selector { body }` with no nested block (an @media's inner rules come one by one). */
function cssRules(source: string): Array<{ selector: string; body: string }> {
  return [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.trim().replace(/\s+/g, ' '),
    body: m[2]!,
  }));
}

/** A selector's comma parts, split only at depth 0, so `:is(a, b)` stays whole. */
function selectorParts(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(selector.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(selector.slice(from).trim());
  return parts.filter(Boolean);
}

/** The classes of a part's first compound: `.toast.calls-toast .x` is toast and calls-toast; `.btn:hover` is btn. */
function leadingClasses(part: string): string[] {
  let depth = 0;
  let end = part.length;
  for (let i = 0; i < part.length; i++) {
    const c = part[i]!;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(c)) {
      end = i;
      break;
    }
  }
  const compound = part.slice(0, end).replace(/\[[^\]]*\]|\([^)]*\)/g, '');
  return [...compound.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]!);
}

// The classes of FD-92's deletions: the leads core, the my-leads page and the playbook.
const RETIRED = /\.(?:lead-|leads-|my-leads|playbook-)[\w-]*/g;

/** Every selector that names a class of the retired leads core, one hit per class. */
export function leadsCoreHits(css: string): string[] {
  return cssRules(css).flatMap(({ selector }) => [...selector.matchAll(RETIRED)].map((m) => `${m[0]} in ${selector}`));
}

const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\(/i;

/** A colour literal in an inline style object or in an svg fill or stroke attribute: a token class or var() is the way. */
export function inlineLiteralHits(tsx: string): string[] {
  const hits: string[] = [];
  for (const m of tsx.matchAll(/style=\{\{[^}]*\}\}/g)) {
    if (LITERAL.test(m[0])) hits.push('style literal');
  }
  for (const m of tsx.matchAll(/\b(fill|stroke)=(?:"([^"]*)"|'([^']*)'|\{\s*['"`]([^'"`]*)['"`]\s*\})/g)) {
    if (LITERAL.test(m[2] ?? m[3] ?? m[4] ?? '')) hits.push(`${m[1]} literal`);
  }
  return hits;
}

/**
 * A leading compound is the class set of each comma part's first compound. One that starts a rule in two stylesheets
 * is a hit (FD-79's reports page and daily-reports.css both started `.rep-card`): the cascade picks by file order.
 * A repeat inside one file is fine, and so is an @media.
 */
export function collisionHits(sheets: Map<string, string>): string[] {
  const owners = new Map<string, Set<string>>();
  for (const [file, css] of sheets) {
    for (const { selector } of cssRules(css)) {
      for (const part of selectorParts(selector)) {
        const classes = leadingClasses(part);
        if (classes.length === 0) continue;
        const key = [...new Set(classes)].sort().map((c) => `.${c}`).join('');
        (owners.get(key) ?? owners.set(key, new Set()).get(key)!).add(file);
      }
    }
  }
  return [...owners].filter(([, files]) => files.size > 1).map(([key, files]) => `${key} starts a rule in ${[...files].sort().join(', ')}`);
}

/**
 * Leading compounds that start a rule in two stylesheets on purpose, with the reason. At most 10. Each is a feature
 * stylesheet extending a shared block (a descendant, a :has() or an attribute variant), never a second base rule for
 * the same property; a stale entry fails the title, so the list shrinks when the code does.
 */
const COLLISION_ALLOWED: Record<string, string> = {
  '.btn': "inbox.css styles the aria-disabled link variant of styles.css's button",
  '.page': "inbox.css lifts the page's width cap when it holds the inbox (.page:has(> .inbox))",
  '.kn-head__side': "styles.css narrows the knowledge header's side column on the phone",
  '.sheet': "booking.css, patients.css and website.css extend ui/Sheet's block (:has() variants, descendants; patients.css holds the base)",
  '.sheet-layer': "booking.css centres the layer for its dialog (:has()); patients.css holds the base",
  '.sheet__body': "workflows.css drops the bottom padding for the switch dialog; patients.css holds the base",
  '.ct-card__foot': "social.css places its due date inside content's card footer",
  '.wf-strip': "demo.css (FD-87's, guarded) spaces its note inside workflows.css's strip",
  '.ib-compose-hint': 'macros.css spaces the macro button after the hint (a sibling rule); inbox.css holds the base',
  '.ts-suite__tools': 'compare.css adds flex-wrap alone; suites.css holds the display, alignment and gap: no property is set in both',
};

const cssFiles = () => walk(SRC).filter((f) => f.endsWith('.css'));
const tsxFiles = () => walk(SRC).filter((f) => f.endsWith('.tsx') && !/\.test\.tsx$/.test(f));

describe('css hygiene (FD-86)', () => {
  it('every route pattern is in SCREENS', async () => {
    const routes = readFileSync(join(SRC, 'app', 'routes.tsx'), 'utf8');
    const lists = ['ADMIN_ROUTES', 'STAFF_ROUTES'].map((name) => {
      const from = routes.indexOf(`export const ${name}: RouteDef[] = [`);
      expect(from, name).toBeGreaterThanOrEqual(0);
      return routes.slice(from, routes.indexOf('\n];', from));
    });
    const patterns = new Set(lists.flatMap((list) => [...list.matchAll(/pattern:\s*'([^']+)'/g)].map((m) => m[1]!)));
    expect(patterns.size).toBeGreaterThan(30);
    const { SCREENS } = (await import(/* @vite-ignore */ pathToFileURL(SCREENS_FILE).href)) as { SCREENS: Array<{ pattern: string }> };
    const listed = new Set(SCREENS.map((s) => s.pattern));
    expect([...patterns].filter((p) => !listed.has(p))).toEqual([]);
    // A screen for a route that no longer exists is as stale as a missing one.
    expect([...listed].filter((p) => !patterns.has(p))).toEqual([]);
  });

  it("SCREENS holds FD-87's card, its dialog empty and typed, the progress and the maintenance screen", async () => {
    const { SCREENS } = (await import(/* @vite-ignore */ pathToFileURL(SCREENS_FILE).href)) as {
      SCREENS: Array<{ pattern: string; name?: string; role: string; widths?: number[]; steps?: Array<Record<string, unknown>> }>;
    };
    const named = (name: string) => SCREENS.filter((s) => s.name === name);
    // The card at all three widths (the phone one is inside phone Settings), as the admin: the dialog and progress are states of /settings
    for (const name of ['demo-card', 'demo-reset-dialog', 'demo-reset-typed', 'demo-reset-progress']) {
      expect(named(name).map((s) => [s.pattern, s.role, s.widths ?? 'all']), name).toEqual([['/settings', 'admin', 'all']]);
    }
    // The maintenance screen sits over another page, and is made by a 503 `resetting` answer
    const maintenance = named('maintenance');
    expect(maintenance.map((s) => s.pattern)).toEqual(['/today']);
    expect(maintenance[0]!.steps?.some((s) => 'stub' in s)).toBe(true);
    // The typed dialog really types the word, and the empty one does not
    expect(named('demo-reset-typed')[0]!.steps?.some((s) => 'type' in s)).toBe(true);
    expect(named('demo-reset-dialog')[0]!.steps?.some((s) => 'type' in s)).toBe(false);
  });

  it('no rule names a class from the retired leads core', () => {
    const hits = cssFiles().flatMap((file) => leadsCoreHits(readFileSync(file, 'utf8')).map((hit) => `${relative(WEB, file)}: ${hit}`));
    expect(hits).toEqual([]);
    expect(leadsCoreHits('.lead-card {}')).toHaveLength(1);
    expect(leadsCoreHits('.leads-row .x, .my-leads-list, .playbook-step:hover { color: red }')).toHaveLength(3);
    expect(leadsCoreHits('.leadership, .leaderboard-x, .playbooks { color: red }')).toEqual([]);
  });

  it('no inline colour literal in tsx', () => {
    const hits = tsxFiles().flatMap((file) => inlineLiteralHits(readFileSync(file, 'utf8')).map((hit) => `${relative(WEB, file)}: ${hit}`));
    expect(hits).toEqual([]);
    expect(inlineLiteralHits("<div style={{ color: '#fff' }} />")).toHaveLength(1);
    expect(inlineLiteralHits('<rect fill="#fff" />')).toHaveLength(1);
    expect(inlineLiteralHits('<path stroke="#fff" />')).toHaveLength(1);
    expect(inlineLiteralHits("<div style={{ color: 'var(--text)', width: 4 }} fill=\"currentColor\" stroke={SERIES[0]} />")).toEqual([]);
  });

  it('no class starts a rule in two stylesheets', () => {
    const sheets = new Map(cssFiles().map((file) => [relative(WEB, file), readFileSync(file, 'utf8')]));
    const hits = collisionHits(sheets);
    expect(Object.keys(COLLISION_ALLOWED).length).toBeLessThanOrEqual(10);
    expect(Object.values(COLLISION_ALLOWED).every((reason) => reason.length > 20)).toBe(true);
    const keyOf = (hit: string) => hit.split(' ')[0]!;
    expect(hits.filter((hit) => !(keyOf(hit) in COLLISION_ALLOWED))).toEqual([]);
    // An entry that no longer collides is stale.
    expect(Object.keys(COLLISION_ALLOWED).filter((key) => !hits.some((hit) => keyOf(hit) === key))).toEqual([]);
    const planted = new Map([
      ['a/a.css', '.rep-card { color: red }'],
      ['b/b.css', '@media (max-width: 600px) { .rep-card:hover { color: blue } }'],
      ['c/c.css', '.rep-card { color: red } .rep-card .x { color: blue } .only-c, .btn { color: red }'],
      ['d/d.css', '.btn:hover { color: red } .toast.calls-toast { top: 0 }'],
      ['e/e.css', '.toast { top: 0 } .parent .btn { top: 1px }'],
    ]);
    // .rep-card starts rules in three files and .btn in two: one hit each. {toast, calls-toast} differs from {toast}.
    expect(collisionHits(planted)).toHaveLength(2);
    expect(collisionHits(new Map([['a.css', '.rep-card { color: red }'], ['b.css', '.rep-card { color: blue }']]))).toHaveLength(1);
    expect(collisionHits(new Map([['a.css', '.rep-card { color: red } .rep-card:hover { color: blue }']]))).toEqual([]);
  });
});
