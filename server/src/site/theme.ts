// The website's theme (FD-67), pure: two colours, a system font stack and a mark. themeCss turns it into CSS custom
// properties for a stylesheet of its own (/assets/site/theme.css): no inline style anywhere. A colour reaches CSS only
// as #rrggbb, checked here again, so a stored value can never close the rule. The text colour on each is black or
// white, whichever contrasts more; one of the two always reaches 4.5:1 (WCAG AA).

import { z } from 'zod';
import type { SiteTheme } from '../contracts.js';

const HEX = /^#[0-9a-fA-F]{6}$/;

export const SiteThemeSchema: z.ZodType<SiteTheme> = z.strictObject({
  primary: z.string().regex(HEX),
  accent: z.string().regex(HEX),
  font: z.enum(['sans', 'serif', 'rounded']),
  mark: z.enum(['tooth', 'smile', 'leaf', 'none']),
});

/** The seed's theme (the `site_theme` setting until FD-68 edits it). */
export const DEFAULT_SITE_THEME: SiteTheme = { primary: '#0F766E', accent: '#F59E0B', font: 'rounded', mark: 'tooth' };

/** System stacks only: nothing is downloaded. */
const FONT_STACKS: Record<SiteTheme['font'], string> = {
  sans: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  serif: "Charter, 'Bitstream Charter', 'Sitka Text', Cambria, Georgia, 'Times New Roman', serif",
  rounded: "ui-rounded, 'SF Pro Rounded', 'Hiragino Maru Gothic ProN', Quicksand, Comfortaa, Manjari, 'Arial Rounded MT', 'Arial Rounded MT Bold', Calibri, source-sans-pro, system-ui, sans-serif",
};

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  if (!HEX.test(hex)) throw new RangeError('not a #rrggbb colour');
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 0xff) + 0.7152 * channel((n >> 8) & 0xff) + 0.0722 * channel(n & 0xff);
}

/** WCAG 2's contrast ratio of two #rrggbb colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever contrasts more with the colour. */
function textOn(hex: string): '#000000' | '#ffffff' {
  return contrastRatio(hex, '#000000') >= contrastRatio(hex, '#ffffff') ? '#000000' : '#ffffff';
}

/** The theme's custom properties. Throws RangeError on a theme the schema refuses. */
export function themeCss(t: SiteTheme): string {
  const parsed = SiteThemeSchema.safeParse(t);
  if (!parsed.success) throw new RangeError('invalid site theme');
  const primary = parsed.data.primary.toLowerCase();
  const accent = parsed.data.accent.toLowerCase();
  return [
    ':root {',
    `  --primary: ${primary};`,
    `  --on-primary: ${textOn(primary)};`,
    `  --accent: ${accent};`,
    `  --on-accent: ${textOn(accent)};`,
    `  --font: ${FONT_STACKS[parsed.data.font]};`,
    '}',
    '',
  ].join('\n');
}
