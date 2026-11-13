import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DemoDataNote } from './DemoDataNote';

describe('DemoDataNote', () => {
  it('draws the line with its tooltip, and nothing without a notice', () => {
    const html = renderToStaticMarkup(<DemoDataNote notice={{ from: '2026-10-12', to: '2026-11-10', conversations: 3, calls: 2 }} />);
    expect(html).toContain('Includes demo history · Oct 12 – Nov 10');
    expect(html).toContain('title="Generated past activity on fictional patients. Reset demo removes it."');
    expect(renderToStaticMarkup(<DemoDataNote notice={null} />)).toBe('');
  });

  it('is drawn in the warning tint', () => {
    const css = readFileSync(new URL('./demo.css', import.meta.url), 'utf8');
    const rule = css.match(/\.demo-note \{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('background: var(--warning-50)');
  });
});
