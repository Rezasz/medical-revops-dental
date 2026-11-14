import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BAR_QUERY, DESK_SPLIT_QUERY, SIDEBAR_QUERY } from './lib/useMediaQuery';

const css = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

/** Declarations of the first rule whose selector list is exactly `selector`. */
function rule(source: string, selector: string): string {
  // The selector must start the rule: preceded by the file start, a closing brace or a comment.
  const at = source.search(new RegExp(`(^|[{}/]\\s*\\n)[ \\t]*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`));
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

/** Every declaration block in `source` whose selector list names `selector`, joined: grouped and single rules alike. */
function declared(source: string, selector: string): string {
  const found: string[] = [];
  // Comments sit in front of selectors, so they go first.
  for (const m of source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1]!.split(',').some((s) => s.trim() === selector)) found.push(m[2]!);
  }
  return found.join('\n');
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
  const styles = css('./styles.css');

  it('keeps every form field at 16px or more, so iOS Safari does not zoom in on focus', () => {
    const fields = rule(css('./styles.css'), 'input,\nselect,\ntextarea');
    const size = /font-size:\s*(\d+)px/.exec(fields)?.[1];
    expect(Number(size)).toBeGreaterThanOrEqual(16);
  });

  it('below 768px the bar shows, the menu button hides, and the page pads for the bar', () => {
    // The code and the CSS switch at the same width, and it is the complement of 768px.
    expect(BAR_QUERY).toBe('(max-width: 767.98px)');
    const { inside, outside } = splitMedia(styles, BAR_QUERY);
    // One Main nav at any width: the sidebar, its backdrop and the menu button are gone below 768px.
    for (const selector of ['.sidebar', '.drawer-backdrop', '.topbar__menu']) {
      expect(declared(inside, selector), `${selector} under the phone query`).toMatch(/display:\s*none/);
    }
    // The bar is fixed to the bottom and not hidden by CSS here (BottomBar draws nothing while barVisible is false).
    const bar = declared(splitMedia(outside, '(min-width: 768px)').outside, '.bottom-bar');
    expect(bar).toMatch(/position:\s*fixed/);
    expect(bar).toMatch(/bottom:\s*0/);
    expect(bar).not.toMatch(/display:\s*none/);
    // Over the page, the fab (15) and the toasts (30); under the sheets (50), which also cover the ask dock (45).
    const z = (selector: string, source = styles) => Number(/z-index:\s*(\d+)/.exec(declared(source, selector))?.[1]);
    expect(z('.bottom-bar')).toBe(38);
    expect(z('.bottom-bar')).toBeGreaterThan(z('.toast'));
    expect(z('.bottom-bar')).toBeGreaterThan(z('.fab', css('./features/staff/staff.css')));
    expect(z('.bottom-bar')).toBeLessThan(z('.sheet-layer', css('./features/patients/patients.css')));
    // The page pads for the bar's 64px, only while the shell has the bar, and only on a phone.
    expect(declared(inside, '.shell--bar .page')).toMatch(/padding-bottom:\s*calc\(\s*64px\s*\+/);
    expect(outside).not.toContain('.shell--bar');
    // The inbox is as tall as the window, so it gives the bar's 64px back instead of padding.
    expect(declared(inside, '.shell--bar .inbox')).toMatch(/-\s*64px\s*-\s*env\(safe-area-inset-bottom\)/);
    // Bottom-fixed elements sit above the bar, in the phone block.
    expect(declared(inside, '.shell--bar .toast')).toMatch(/bottom:\s*calc\(\s*64px\s*\+/);
    expect(declared(inside, '.shell--bar .fab')).toMatch(/bottom:\s*calc\(\s*64px\s*\+/);
    expect(declared(inside, 'body:has(.toast) .shell--bar .fab')).toMatch(/bottom:\s*calc\(\s*\d+px\s*\+\s*env\(safe-area-inset-bottom\)\s*\)/);
  });

  it('from 768px the bar is gone and the drawer works as before', () => {
    const { inside: phone, outside } = splitMedia(styles, BAR_QUERY);
    // The bar is display: none from 768px.
    const from768 = splitMedia(styles, '(min-width: 768px)').inside;
    expect(declared(from768, '.bottom-bar')).toMatch(/display:\s*none/);
    // The drawer's own rules are untouched outside the phone block: off canvas, opens on --open, a backdrop and a menu button.
    expect(declared(outside, '.sidebar')).toMatch(/transform:\s*translateX\(-100%\)/);
    expect(declared(outside, '.sidebar')).not.toMatch(/display:\s*none/);
    expect(declared(outside, '.sidebar--open')).toMatch(/transform:\s*none/);
    expect(declared(outside, '.drawer-backdrop')).toMatch(/position:\s*fixed/);
    expect(rule(outside, '.topbar__menu')).toMatch(/display:\s*grid/);
    // The phone block only hides the drawer's parts and moves the bottom-fixed elements: it does not restyle the page.
    expect(declared(phone, '.page')).toBe('');
    expect(declared(phone, '.topbar')).toBe('');
  });

  it('the bar pads for the safe area', () => {
    const { inside } = splitMedia(styles, BAR_QUERY);
    const bar = declared(styles, '.bottom-bar');
    expect(bar).toMatch(/height:\s*calc\(\s*64px\s*\+\s*env\(safe-area-inset-bottom\)\s*\)/);
    expect(bar).toMatch(/padding-bottom:\s*env\(safe-area-inset-bottom\)/);
    for (const selector of ['.shell--bar .page', '.shell--bar .toast', '.shell--bar .fab']) {
      expect(declared(inside, selector), selector).toContain('env(safe-area-inset-bottom)');
    }
  });

  it('the knowledge header lets its tab row shrink to the phone, so the row scrolls inside itself and not the page', () => {
    // At 390px the five tabs are 529px wide: without min-width: 0 the header grows to them and the page scrolls sideways.
    const { inside } = splitMedia(styles, BAR_QUERY);
    expect(declared(inside, '.kn-head__side')).toMatch(/min-width:\s*0/);
    expect(declared(css('./features/assistant/tabs.css'), '.assistant-tabs')).toMatch(/overflow-x:\s*auto/);
  });

  it('desk-only hints are hidden below 1024px and shown from it', () => {
    const { inside, outside } = splitMedia(css('./styles.css'), SIDEBAR_QUERY);
    expect(rule(outside, '.desk-only')).toMatch(/display:\s*none/);
    expect(rule(inside, '.desk-only')).toMatch(/display:\s*inline/);
  });
});
