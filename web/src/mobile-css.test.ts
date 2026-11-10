import { readFileSync } from 'node:fs';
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

  it('shows both playground panes only at desktop width', () => {
    const { inside, outside } = splitMedia(css('./features/playground/playground.css'), DESK);
    expect(inside).toContain('.playground__pane[hidden]');
    expect(outside).not.toContain('.playground__pane[hidden]');
  });

  it('opens the leads split view at the width the code switches at', () => {
    const { inside } = splitMedia(css('./features/leads/leads.css'), DESK_SPLIT_QUERY);
    expect(inside).toContain('.leads-desk {');
  });
});

describe('iPhone fit', () => {
  it('keeps every form field at 16px or more, so iOS Safari does not zoom in on focus', () => {
    const fields = rule(css('./styles.css'), 'input,\nselect,\ntextarea');
    const size = /font-size:\s*(\d+)px/.exec(fields)?.[1];
    expect(Number(size)).toBeGreaterThanOrEqual(16);
  });

  it('the lead composer sits flush with the bottom edge, leaving no gap for the conversation to show through', () => {
    const wrap = rule(css('./features/leads/leads.css'), '.composer-wrap');
    // The home-indicator strip is covered by the composer's own opaque background, not left empty below it.
    expect(wrap).toMatch(/bottom:\s*0\s*;/);
    // Its own 16px bottom padding stays, with the inset added to it.
    expect(wrap).toMatch(/padding(-bottom)?:[^;]*calc\(16px \+ env\(safe-area-inset-bottom\)\)/);
    expect(wrap).toMatch(/background:\s*var\(--bg\)/);
    // The phone has no bottom tab bar any more, so nothing may offset from one.
    for (const file of ['./styles.css', './features/leads/leads.css', './features/agents/agents.css', './features/playbooks/playbooks.css']) {
      expect(css(file), file).not.toMatch(/tabbar/);
    }
  });

  it('desk-only hints are hidden below 1024px and shown from it', () => {
    const { inside, outside } = splitMedia(css('./styles.css'), SIDEBAR_QUERY);
    expect(rule(outside, '.desk-only')).toMatch(/display:\s*none/);
    expect(rule(inside, '.desk-only')).toMatch(/display:\s*inline/);
  });
});
