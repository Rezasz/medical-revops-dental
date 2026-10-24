import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

/** Declarations of the first rule whose selector list is exactly `selector`. */
function rule(source: string, selector: string): string {
  // The selector must start the rule: preceded by the file start, a closing brace or a comment.
  const at = source.search(new RegExp(`(^|[}/]\\s*\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`));
  expect(at, `rule ${selector}`).toBeGreaterThanOrEqual(0);
  return source.slice(source.indexOf('{', at) + 1, source.indexOf('}', at));
}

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
