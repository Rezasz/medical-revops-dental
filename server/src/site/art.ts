// The site's bundled art (FD-67): no uploads in M5. Each is a small SVG with shapes only: no script, no style element,
// no link and no reference to another file, served with its own `default-src 'none'` policy (routes.ts). The xmlns
// value is a namespace name, never fetched.

const svg = (w: number, h: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-hidden="true">${body}</svg>`;

const TOOTH_PATH = 'M17 5c-3 0-5 1.6-8 1.6S5.5 5 4 6.3C1.6 8.4 2.4 13 4 16.5c1.3 2.9 1.6 7.4 3.4 11 .9 1.8 2.9 1.6 3.4-.4.7-2.9 1.3-6.4 3.2-6.4h6c1.9 0 2.5 3.5 3.2 6.4.5 2 2.5 2.2 3.4.4 1.8-3.6 2.1-8.1 3.4-11 1.6-3.5 2.4-8.1 0-10.2C28.5 5 27 6.6 25 6.6S20 5 17 5z';

/** Hero art, 520 × 390. */
export const SITE_ART: Readonly<Record<'smile' | 'chair' | 'sunrise' | 'tooth', string>> = {
  smile: svg(
    520,
    390,
    '<rect width="520" height="390" rx="28" fill="#e6f2f0"/>' +
      '<circle cx="260" cy="195" r="130" fill="#fdf3dc"/>' +
      '<circle cx="215" cy="160" r="14" fill="#1f3b38"/><circle cx="305" cy="160" r="14" fill="#1f3b38"/>' +
      '<path d="M180 215q80 90 160 0" fill="none" stroke="#1f3b38" stroke-width="14" stroke-linecap="round"/>' +
      '<path d="M205 228q55 42 110 0z" fill="#ffffff"/>' +
      '<circle cx="95" cy="80" r="22" fill="#cfe7e3"/><circle cx="440" cy="310" r="30" fill="#cfe7e3"/>',
  ),
  chair: svg(
    520,
    390,
    '<rect width="520" height="390" rx="28" fill="#eef2f6"/>' +
      '<rect x="110" y="300" width="300" height="18" rx="9" fill="#c4ced8"/>' +
      '<path d="M150 290h200l30-70H190z" fill="#5b8f89"/>' +
      '<path d="M190 220l-40-110q-6-20 14-24l20-4q16-2 22 14l34 124z" fill="#6fa6a0"/>' +
      '<rect x="245" y="300" width="30" height="40" fill="#9aa8b6"/>' +
      '<path d="M360 90h70v14h-28v80h-14v-80h-28z" fill="#9aa8b6"/><circle cx="395" cy="200" r="16" fill="#fdf3dc"/>',
  ),
  sunrise: svg(
    520,
    390,
    '<rect width="520" height="390" rx="28" fill="#fdf1e3"/>' +
      '<circle cx="260" cy="270" r="110" fill="#f7c873"/>' +
      '<rect x="0" y="270" width="520" height="120" fill="#e3ece9"/>' +
      '<path d="M260 120v-50M170 155l-30-36M350 155l30-36M120 230H70M400 230h50" stroke="#e8a94a" stroke-width="12" stroke-linecap="round"/>' +
      '<rect x="0" y="330" width="520" height="60" fill="#cfdedb"/>',
  ),
  tooth: svg(
    520,
    390,
    '<rect width="520" height="390" rx="28" fill="#e9f1f6"/>' +
      `<g transform="translate(160 70) scale(6.2)"><path d="${TOOTH_PATH}" fill="#ffffff" stroke="#7aa5b8" stroke-width="1.2"/></g>` +
      '<path d="M120 320h280" stroke="#c4d6df" stroke-width="10" stroke-linecap="round"/>',
  ),
};

/** Header marks, 34 × 34, drawn in a mid tone that reads on light and dark headers. */
export const SITE_MARKS: Readonly<Record<'tooth' | 'smile' | 'leaf', string>> = {
  tooth: svg(34, 34, `<path d="${TOOTH_PATH}" fill="#ffffff" stroke="#5b8f89" stroke-width="2"/>`),
  smile: svg(
    34,
    34,
    '<circle cx="17" cy="17" r="15" fill="#5b8f89"/><circle cx="12" cy="13" r="2" fill="#ffffff"/><circle cx="22" cy="13" r="2" fill="#ffffff"/>' +
      '<path d="M10 19q7 7 14 0" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>',
  ),
  leaf: svg(34, 34, '<path d="M6 28C6 14 14 6 29 5c0 15-8 23-22 23z" fill="#5b8f89"/><path d="M8 26L22 12" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>'),
};
