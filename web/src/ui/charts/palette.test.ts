import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AFTER_HOURS_OPACITY, SERIES, seriesColor } from './palette';

const css = readFileSync(new URL('../../styles.css', import.meta.url), 'utf8');

/** The body of the first block whose header is exactly `header`, braces balanced. */
function block(source: string, header: string): string {
  const at = source.indexOf(`${header} {`);
  expect(at, `block ${header}`).toBeGreaterThanOrEqual(0);
  let depth = 1;
  let i = at + header.length + 2;
  const start = i;
  for (; depth > 0 && i < source.length; i++) depth += source[i] === '{' ? 1 : source[i] === '}' ? -1 : 0;
  return source.slice(start, i - 1);
}

function declarations(body: string): Map<string, string> {
  return new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const LIGHT = declarations(block(css, ':root'));
const DARK = declarations(block(css, ':root[data-theme="dark"]'));
const SYSTEM_DARK = declarations(block(block(css, '@media (prefers-color-scheme: dark)'), ':root:not([data-theme="light"])'));

function series(tokens: Map<string, string>, where: string): string[] {
  return [1, 2, 3, 4, 5, 6].map((n) => {
    const value = tokens.get(`--series-${n}`);
    expect(value ?? '(missing)', `${where} --series-${n}`).toMatch(/^#[0-9a-f]{6}$/i);
    return value!.toLowerCase();
  });
}

const channels = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** WCAG 2 contrast ratio. */
function contrast(a: string, b: string): number {
  const lum = (hex: string): number => {
    const [r, g, bl] = channels(hex).map(linear) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** CIELAB lightness L* and the hue angle of CIELAB's chroma plane, in degrees (D65). */
function lab(hex: string): { L: number; hue: number } {
  const [r, g, b] = channels(hex).map(linear) as [number, number, number];
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)] as [number, number, number];
  return { L: 116 * fy - 16, hue: ((Math.atan2(200 * (fy - fz), 500 * (fx - fy)) * 180) / Math.PI + 360) % 360 };
}

/** `fg` at `alpha` over `bg`, per channel in sRGB and rounded to 8 bits, as a browser composites `fill-opacity`. */
function blend(fg: string, bg: string, alpha: number): string {
  const f = channels(fg);
  const b = channels(bg);
  const hex = f.map((c, i) => Math.round((alpha * c + (1 - alpha) * b[i]!) * 255).toString(16).padStart(2, '0'));
  return `#${hex.join('')}`;
}

describe('chart palette', () => {
  it('six series in all three blocks, the two dark lists equal, at least 3:1 against --surface in light and dark, and neighbours apart by at least 15 L* or 25° of hue', () => {
    const light = series(LIGHT, 'light');
    const dark = series(DARK, 'dark');
    const system = series(SYSTEM_DARK, 'system dark');
    expect(system).toEqual(dark);

    for (const [name, list, surface] of [
      ['light', light, LIGHT.get('--surface')],
      ['dark', dark, DARK.get('--surface')],
    ] as const) {
      expect(surface ?? '(missing)', `${name} --surface`).toMatch(/^#[0-9a-f]{6}$/i);
      list.forEach((colour, i) => expect(contrast(colour, surface!), `${name} series ${i + 1} on --surface`).toBeGreaterThanOrEqual(3));
      for (let i = 0; i + 1 < list.length; i++) {
        const [a, b] = [lab(list[i]!), lab(list[i + 1]!)];
        const apart = Math.abs(a.L - b.L);
        const turn = Math.abs(a.hue - b.hue) % 360;
        const hue = Math.min(turn, 360 - turn);
        expect(apart >= 15 || hue >= 25, `${name} series ${i + 1} and ${i + 2}: ${apart.toFixed(1)} L*, ${hue.toFixed(0)}°`).toBe(true);
      }
    }
  });

  it('series 1 and 2 start from the accent and the second accent, and the dark lists have their own values', () => {
    expect(series(LIGHT, 'light').slice(0, 2)).toEqual([LIGHT.get('--accent'), LIGHT.get('--accent-2')]);
    expect(series(DARK, 'dark').slice(0, 2)).toEqual([DARK.get('--accent'), DARK.get('--accent-2')]);
    // Not flipped: the lighter colours of the dark list are chosen, so the two lists differ.
    expect(series(DARK, 'dark')).not.toEqual(series(LIGHT, 'light'));
  });

  it('SERIES names the six tokens in order, and the colour of an index wraps', () => {
    expect(SERIES).toEqual(['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)']);
    expect(seriesColor(0)).toBe('var(--series-1)');
    expect(seriesColor(5)).toBe('var(--series-6)');
    expect(seriesColor(6)).toBe('var(--series-1)');
    expect(seriesColor(-1)).toBe('var(--series-6)');
  });

  it('the after-hours bars blend to at least 3:1 against --surface in light and dark, and stand apart from series 1', () => {
    expect(AFTER_HOURS_OPACITY).toBeGreaterThan(0);
    expect(AFTER_HOURS_OPACITY).toBeLessThanOrEqual(1);
    for (const [name, tokens] of [
      ['light', LIGHT],
      ['dark', DARK],
      ['system dark', SYSTEM_DARK],
    ] as const) {
      const surface = tokens.get('--surface')!;
      const [one, two] = series(tokens, name);
      const shown = blend(two!, surface, AFTER_HOURS_OPACITY);
      expect(contrast(shown, surface), `${name}: after-hours bar ${shown} on --surface`).toBeGreaterThanOrEqual(3);
      // The after-hours segment sits on the office segment (series 1) in a stacked hour.
      const [a, b] = [lab(shown), lab(one!)];
      const apart = Math.abs(a.L - b.L);
      const turn = Math.abs(a.hue - b.hue) % 360;
      const hue = Math.min(turn, 360 - turn);
      expect(apart >= 15 || hue >= 25, `${name}: after-hours bar and series 1: ${apart.toFixed(1)} L*, ${hue.toFixed(0)}°`).toBe(true);
    }
  });
});
