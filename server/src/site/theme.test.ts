import { describe, expect, it } from 'vitest';
import type { SiteTheme } from '../contracts.js';
import { contrastRatio, DEFAULT_SITE_THEME, SiteThemeSchema, themeCss } from './theme.js';

const theme = (over: Partial<SiteTheme> = {}): SiteTheme => ({ primary: '#0F766E', accent: '#F59E0B', font: 'rounded', mark: 'tooth', ...over });
const varOf = (css: string, name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`).exec(css);
  if (!m) throw new Error(`no --${name}`);
  return m[1] as string;
};

describe('the site theme', () => {
  it('text on primary and accent reaches 4.5:1', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    // #777777 on white is just under the bar, #767676 just over.
    expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(4.5);
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5);

    // The seed's colours, the greys around the crossover, and a spread of hues.
    const colours = ['#0F766E', '#F59E0B', '#777777', '#767676', '#808080', '#595959', '#ffffff', '#000000', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff'];
    for (let i = 0; i < 64; i += 1) colours.push(`#${((i * 0x3f1d27 + 0x1234) & 0xffffff).toString(16).padStart(6, '0')}`);
    for (const c of colours) {
      const css = themeCss(theme({ primary: c, accent: c }));
      for (const [bg, fg] of [
        ['primary', 'on-primary'],
        ['accent', 'on-accent'],
      ] as const) {
        expect(varOf(css, bg), c).toBe(c.toLowerCase());
        expect(['#000000', '#ffffff'], c).toContain(varOf(css, fg));
        expect(contrastRatio(varOf(css, bg), varOf(css, fg)), `${fg} on ${c}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // The seed's teal takes white text, its amber black.
    const seed = themeCss(DEFAULT_SITE_THEME);
    expect([varOf(seed, 'on-primary'), varOf(seed, 'on-accent')]).toEqual(['#ffffff', '#000000']);
    // Each font is a system stack: nothing to download.
    for (const font of ['sans', 'serif', 'rounded'] as const) expect(themeCss(theme({ font }))).not.toMatch(/url\(|@import|@font-face/);
  });

  it('a bad colour is refused', () => {
    for (const bad of ['red', '#fff', '#0f766e;}body{display:none', 'url(https://evil.example/x)', '#0F766G', ' #0F766E', '#0F766E ', '']) {
      expect(SiteThemeSchema.safeParse(theme({ primary: bad })).success, bad).toBe(false);
      expect(SiteThemeSchema.safeParse(theme({ accent: bad })).success, bad).toBe(false);
      expect(() => themeCss(theme({ primary: bad })), bad).toThrow(RangeError);
      expect(() => themeCss(theme({ accent: bad })), bad).toThrow(RangeError);
    }
    expect(() => themeCss({ ...theme(), font: 'comic' as SiteTheme['font'] })).toThrow(RangeError);
    expect(SiteThemeSchema.safeParse({ ...theme(), mark: 'logo.png' }).success).toBe(false);
    expect(SiteThemeSchema.safeParse({ ...theme(), extra: 1 }).success).toBe(false);
    expect(SiteThemeSchema.safeParse(theme()).success).toBe(true);
  });
});
