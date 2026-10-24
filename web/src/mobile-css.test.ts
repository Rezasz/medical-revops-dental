import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESK_SPLIT_QUERY } from './lib/useMediaQuery';

const css = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

/** Declarations of the first rule whose selector list is exactly `selector`. */
function rule(source: string, selector: string): string {
  // The selector must start the rule: preceded by the file start, a closing brace or a comment.
  const at = source.search(new RegExp(`(^|[}/]\\s*\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`));
  expect(at, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return source.slice(source.indexOf('{', at) + 1, source.indexOf('}', at));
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
  it('drops the tab bar height and shows the sidebar brand only at desktop width', () => {
    const { inside, outside } = splitMedia(css('./styles.css'), DESK);
    expect(inside).toMatch(/--tabbar-h:\s*0px/);
    expect(outside).not.toMatch(/--tabbar-h:\s*0/);
    expect(rule(outside, '.tabbar__brand,\n.desk-only')).toMatch(/display:\s*none/);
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

  it('pins the lead composer flush to the tab bar, leaving no gap for the conversation to show through', () => {
    const wrap = rule(css('./features/leads/leads.css'), '.composer-wrap');
    expect(wrap).toMatch(/bottom:\s*calc\(var\(--tabbar-h\) \+ env\(safe-area-inset-bottom\)\)/);
  });
});
