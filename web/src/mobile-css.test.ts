import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESK_SPLIT_QUERY, SIDEBAR_QUERY } from './lib/useMediaQuery';

const css = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

/** Declarations of the first rule whose selector list is exactly `selector`. */
function rule(source: string, selector: string): string {
  // The selector must start the rule: preceded by the file start, a closing brace or a comment.
  const at = source.search(new RegExp(`(^|[}/]\\s*\\n)[ \\t]*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`));
  expect(at, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  const open = source.indexOf('{', at);
  return source.slice(open + 1, source.indexOf('}', open));
}

/** Splits a stylesheet into the bodies of its `@media <query>` blocks and everything else. */
function splitMedia(source: string, query: string): { inside: string; outside: string } {
  const head = `@media ${query} {`;
  let inside = '';
  let outside = '';
  let from = 0;
  for (let at = source.indexOf(head); at !== -1; at = source.indexOf(head, from)) {
    outside += source.slice(from, at);
    let depth = 1;
    let i = at + head.length;
    for (; depth > 0 && i < source.length; i++) depth += source[i] === '{' ? 1 : source[i] === '}' ? -1 : 0;
    inside += source.slice(at + head.length, i - 1);
    from = i;
  }
  return { inside, outside: outside + source.slice(from) };
}

const DESK = '(min-width: 1024px)';

describe('desktop layout stays off the phone', () => {
  it('the sidebar shows from 1024px and the drawer below it', () => {
    // The CSS switches at the width the code switches at.
    expect(SIDEBAR_QUERY).toBe('(min-width: 1024px)');
    const { inside, outside } = splitMedia(css('./styles.css'), SIDEBAR_QUERY);
    // Below 1024px the sidebar is an off-canvas drawer, with a backdrop and a menu button to open it.
    expect(rule(outside, '.sidebar')).toMatch(/transform:\s*translateX\(-100%\)/);
    expect(rule(outside, '.sidebar--open')).toMatch(/transform:\s*none/);
    expect(rule(outside, '.drawer-backdrop')).toMatch(/position:\s*fixed/);
    expect(outside).not.toMatch(/--sidebar-w:/);
    // From 1024px it is a fixed column, the page makes room for it, and the drawer controls go.
    expect(inside).toMatch(/--sidebar-w:\s*232px/);
    expect(rule(inside, '.sidebar')).toMatch(/transform:\s*none/);
    expect(rule(inside, '.shell')).toMatch(/padding-left:\s*var\(--sidebar-w\)/);
    expect(rule(inside, '.topbar__menu')).toMatch(/display:\s*none/);
    expect(rule(inside, '.drawer-backdrop')).toMatch(/display:\s*none/);
  });

  it('opens the patients split view at the width the code switches at', () => {
    const { inside, outside } = splitMedia(css('./features/patients/patients.css'), DESK_SPLIT_QUERY);
    expect(inside).toContain('.patients-desk--open {');
    expect(outside).not.toContain('.patients-desk--open {');
  });
});

/** Every stylesheet a module under `dir` imports, recursively, as URLs. */
function importedCss(dir: URL): URL[] {
  const out: URL[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...importedCss(new URL(`${e.name}/`, dir)));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
      const module = new URL(e.name, dir);
      for (const m of readFileSync(module, 'utf8').matchAll(/^import\s+['"](\.[^'"]+\.css)['"]/gm)) out.push(new URL(m[1]!, module));
    }
  }
  return out;
}

describe('patients page', () => {
  it('the patients page loads its search box and filter row styles', () => {
    // What the page gets: the app-wide styles.css (main.tsx imports it), and whatever its own modules import. A rule
    // moved to a stylesheet the page does not load is not found.
    const own = importedCss(new URL('./features/patients/', import.meta.url));
    expect(own.length).toBeGreaterThan(0);
    const loaded = [css('./styles.css'), ...[...new Set(own.map(String))].map((u) => readFileSync(new URL(u), 'utf8'))].join('\n');
    // The search icon sits inside the box, and the input leaves room for it.
    expect(rule(loaded, '.topbar-search svg')).toMatch(/position:\s*absolute/);
    expect(rule(loaded, '.topbar-search input')).toMatch(/padding-left:\s*40px|padding:\s*\S+\s+\S+\s+\S+\s+40px/);
    // The filter chips are a spaced row that scrolls sideways on a phone.
    const chips = rule(loaded, '.chips-row');
    expect(chips).toMatch(/display:\s*flex/);
    expect(chips).toMatch(/overflow-x:\s*auto/);
  });
});

describe('iPhone fit', () => {
  it('keeps every form field at 16px or more, so iOS Safari does not zoom in on focus', () => {
    const fields = rule(css('./styles.css'), 'input,\nselect,\ntextarea');
    const size = /font-size:\s*(\d+)px/.exec(fields)?.[1];
    expect(Number(size)).toBeGreaterThanOrEqual(16);
  });

  it('nothing offsets from the bottom tab bar the phone no longer has', () => {
    for (const file of ['./styles.css', './features/staff/staff.css']) {
      expect(css(file), file).not.toMatch(/tabbar/);
    }
  });

  it('desk-only hints are hidden below 1024px and shown from it', () => {
    const { inside, outside } = splitMedia(css('./styles.css'), SIDEBAR_QUERY);
    expect(rule(outside, '.desk-only')).toMatch(/display:\s*none/);
    expect(rule(inside, '.desk-only')).toMatch(/display:\s*inline/);
  });
});
