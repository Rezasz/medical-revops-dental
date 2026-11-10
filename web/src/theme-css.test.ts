import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');

/** The body of the first block whose header is exactly `header`, with nested braces balanced. */
function block(source: string, header: string): string {
  const at = source.indexOf(`${header} {`);
  expect(at, `block ${header}`).toBeGreaterThanOrEqual(0);
  let depth = 1;
  let i = at + header.length + 2;
  const start = i;
  for (; depth > 0 && i < source.length; i++) depth += source[i] === '{' ? 1 : source[i] === '}' ? -1 : 0;
  return source.slice(start, i - 1);
}

/** Names of the custom properties declared in `body` whose value is a colour literal (hex, rgb, hsl). */
function colourTokens(body: string): string[] {
  const names: string[] = [];
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    if (/^(#|rgba?\(|hsla?\()/i.test(m[2]!.trim())) names.push(m[1]!);
  }
  return names.sort();
}

describe('theme tokens', () => {
  it('every colour token has a dark value', () => {
    const light = colourTokens(block(css, ':root'));
    const dark = colourTokens(block(css, ':root[data-theme="dark"]'));
    const system = colourTokens(block(block(css, '@media (prefers-color-scheme: dark)'), ':root:not([data-theme="light"])'));
    expect(light.length).toBeGreaterThan(15);
    expect(dark).toEqual(light);
    expect(system).toEqual(light);
  });

  it('declares the names the contract lists', () => {
    const light = colourTokens(block(css, ':root'));
    for (const name of ['bg', 'surface', 'surface-2', 'border', 'text', 'muted', 'accent', 'accent-2', 'accent-50', 'danger', 'danger-50', 'warning', 'warning-50', 'success', 'success-50', 'focus']) {
      expect(light, name).toContain(`--${name}`);
    }
  });
});
