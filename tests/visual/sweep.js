// The in-page sweep (plan FD-86): one function expression, which shots.mjs evaluates in each page with
// `(<this file>)({ theme, width })` and reads back as JSON. It measures; it never prints, and it returns selectors built
// from tag names, ids and classes only, never an attribute value or any text: an aria-label can hold a patient's name.
// Run by hand, never by `pnpm -r test`.
(function sweep(opts) {
  const theme = opts && opts.theme === 'dark' ? 'dark' : 'light';
  const doc = document;
  const root = doc.documentElement;
  const view = window;

  // ───────── helpers ─────────
  const parse = (css) => {
    // getComputedStyle returns rgb()/rgba() for every colour this app uses; anything else is treated as unknown.
    const m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?\s*\)$/.exec(css || '');
    if (!m) return null;
    let a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    if (Number.isNaN(a)) a = 1;
    return { r: +m[1], g: +m[2], b: +m[3], a };
  };
  const over = (top, under) => ({
    r: top.r * top.a + under.r * (1 - top.a),
    g: top.g * top.a + under.g * (1 - top.a),
    b: top.b * top.a + under.b * (1 - top.a),
    a: 1,
  });
  const lum = (c) => {
    const ch = [c.r, c.g, c.b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const cls = (el) => {
    const c = el.getAttribute && el.getAttribute('class');
    return typeof c === 'string' ? c.split(/\s+/).filter(Boolean).slice(0, 3) : [];
  };
  const one = (el) => {
    const id = el.id && /^[\w-]{1,40}$/.test(el.id) ? '#' + el.id : '';
    return el.tagName.toLowerCase() + id + cls(el).map((c) => '.' + c).join('');
  };
  const sel = (el) => {
    const parent = el.parentElement;
    return (parent && parent !== root && parent !== doc.body ? one(parent) + ' > ' : '') + one(el);
  };
  const visible = (el) => {
    if (el.closest('[hidden], [inert]')) return false;
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
    const s = view.getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0;
  };
  const inDocument = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < root.scrollWidth + 1;
  const worst = (list, key, n) => list.sort((a, b) => key(a) - key(b)).slice(0, n);
  const CAP = 40;

  // The nearest opaque ground of an element, layers over it composited, or 'unknown' for a gradient or an image.
  const groundOf = (el) => {
    const layers = [];
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const s = view.getComputedStyle(node);
      const c = parse(s.backgroundColor);
      if (s.backgroundImage && s.backgroundImage !== 'none') return 'unknown';
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 0.99) break;
      }
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    if (layers.length && layers[layers.length - 1].a >= 0.99) base = layers.pop();
    else base = theme === 'dark' ? { r: 0, g: 0, b: 0, a: 1 } : base;
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  };
  const opacityOf = (el) => {
    let o = 1;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) o *= parseFloat(view.getComputedStyle(node).opacity);
    return o;
  };
  const ownOpaque = (s) => {
    const c = parse(s.backgroundColor);
    return c && c.a >= 0.9 && (!s.backgroundImage || s.backgroundImage === 'none') ? c : null;
  };

  // ───────── 1 · sideways scroll ─────────
  const overflowX = Math.max(0, root.scrollWidth - view.innerWidth, doc.body ? doc.body.scrollWidth - view.innerWidth : 0);

  // ───────── 2 · text contrast ─────────
  const lowContrast = [];
  let textChecked = 0;
  let unknownGround = 0;
  const hasOwnText = (el) => {
    for (const n of el.childNodes) if (n.nodeType === 3 && n.nodeValue.trim() !== '') return true;
    return false;
  };
  const isField = (el) => /^(input|textarea|select)$/i.test(el.tagName) && !/^(checkbox|radio|hidden|range|file|color|button|submit|reset|image)$/i.test(el.type || '') && (el.value || '') !== '';
  for (const el of doc.body.querySelectorAll('*')) {
    const svgText = el instanceof SVGElement && /^(text|tspan)$/i.test(el.tagName);
    if (!svgText && !hasOwnText(el) && !isField(el)) continue;
    if (el.closest(':disabled, [aria-disabled="true"]')) continue;
    if (/^(script|style|noscript|option)$/i.test(el.tagName)) continue;
    if (!visible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (!inDocument(rect)) continue;
    const s = view.getComputedStyle(el);
    const fg = parse(svgText ? s.fill : s.color);
    if (!fg) continue;
    const ground = groundOf(el);
    if (ground === 'unknown') {
      unknownGround += 1;
      continue;
    }
    const alpha = fg.a * opacityOf(el);
    const text = over({ r: fg.r, g: fg.g, b: fg.b, a: alpha }, ground);
    const px = parseFloat(s.fontSize);
    const bold = parseInt(s.fontWeight, 10) >= 700;
    const need = px >= 24 || (px >= 18.66 && bold) ? 3 : 4.5;
    textChecked += 1;
    const r = ratio(text, ground);
    if (r < need) lowContrast.push({ sel: sel(el), ratio: Math.round(r * 100) / 100, need });
  }

  // ───────── 4 · tap targets ─────────
  const smallTargets = [];
  let targetsChecked = 0;
  const TARGET = 'a, button, input, select, textarea, [role="button"], [tabindex]';
  const seen = new Set();
  for (const el of doc.body.querySelectorAll(TARGET)) {
    if (el.matches(':disabled, [aria-disabled="true"]') || el.closest('[hidden], [inert]')) continue;
    if (el.matches('[tabindex^="-"], input[type="hidden"]')) continue;
    let box = el;
    if (el.matches('input[type="checkbox"], input[type="radio"]')) box = el.closest('label') || (el.id && doc.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el;
    if (seen.has(box)) continue;
    seen.add(box);
    if (!visible(box)) continue;
    const rect = box.getBoundingClientRect();
    if (!inDocument(rect)) continue;
    // A link in a run of words is not a target of its own.
    if (el.tagName === 'A') {
      const display = view.getComputedStyle(el).display;
      const parent = el.parentElement;
      const around = parent ? (parent.textContent || '').replace(el.textContent || '', '').trim() : '';
      if (display === 'inline' && around !== '') continue;
    }
    targetsChecked += 1;
    if (rect.width < 44 || rect.height < 44) smallTargets.push({ sel: sel(box), w: Math.round(rect.width), h: Math.round(rect.height) });
  }

  // ───────── 5 · light islands (dark: bright boxes; light: dark boxes) ─────────
  const lightIslands = [];
  const bound = (l) => (theme === 'dark' ? l > 0.4 : l < 0.05);
  for (const el of doc.body.querySelectorAll('*')) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40 || !inDocument(rect)) continue;
    const s = view.getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity) === 0) continue;
    const own = ownOpaque(s);
    if (own && bound(lum(own))) lightIslands.push({ sel: sel(el), lum: Math.round(lum(own) * 1000) / 1000 });
    else if (/^(img|svg|canvas|pre)$/i.test(el.tagName)) {
      const ground = groundOf(el.parentElement || el);
      if (ground !== 'unknown' && bound(lum(ground))) lightIslands.push({ sel: sel(el), lum: Math.round(lum(ground) * 1000) / 1000 });
    }
  }

  // ───────── 8 · truncation ─────────
  const truncated = [];
  for (const el of doc.body.querySelectorAll('*')) {
    if (!(el instanceof HTMLElement)) continue;
    const s = view.getComputedStyle(el);
    if (!/^(hidden|clip)$/.test(s.overflowX) && !/^(hidden|clip)$/.test(s.overflow)) continue;
    // A visually hidden label (the sr-only clip, 1 px wide) is not a truncated one.
    if (el.scrollWidth - el.clientWidth <= 1 || el.clientWidth <= 2) continue;
    if (!visible(el) || (el.textContent || '').trim() === '') continue;
    const ellipsis = s.textOverflow === 'ellipsis';
    const titled = el.hasAttribute('title');
    if (!ellipsis || !titled) truncated.push({ sel: sel(el) });
  }

  // ───────── 9 · literal paint in SVG ─────────
  const literalPaint = [];
  const okPaint = /^(none|transparent|currentcolor|inherit|var\(\s*--[\w-]+[^)]*\)|url\([^)]*\))$/i;
  for (const el of doc.body.querySelectorAll('svg, svg *')) {
    for (const attr of ['fill', 'stroke']) {
      const v = el.getAttribute(attr);
      if (v !== null && !okPaint.test(v.trim())) literalPaint.push({ sel: sel(el), attr });
    }
  }

  // ───────── unused selectors ─────────
  const dynamic = /::?[\w-]+(?:\([^)]*\))?/g;
  const unmatched = new Set();
  const stripped = (part) =>
    part.replace(dynamic, (m) => (/^::?(not|is|where|has|first-child|last-child|nth-child|nth-of-type|first-of-type|last-of-type|only-child|checked|disabled|enabled|empty|root|required|invalid|placeholder-shown|read-only|indeterminate|open|popover-open)\b/.test(m) ? m : ''));
  const tested = (selector) => {
    // Split at depth 0, drop hover/focus/active and pseudo-elements, and ask the page about what is left.
    const parts = [];
    let depth = 0;
    let from = 0;
    for (let i = 0; i < selector.length; i++) {
      const c = selector[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) {
        parts.push(selector.slice(from, i));
        from = i + 1;
      }
    }
    parts.push(selector.slice(from));
    return parts.some((raw) => {
      let part = stripped(raw.trim());
      if (part === '' || /[>+~]\s*$/.test(part)) part = part.replace(/[>+~]\s*$/, '').trim() || '*';
      try {
        return doc.querySelector(part) !== null;
      } catch (e) {
        return true; // a selector this browser cannot parse is not reported as unused
      }
    });
  };
  const visit = (rules) => {
    for (const rule of rules) {
      if (rule.cssRules && !rule.selectorText) visit(rule.cssRules);
      else if (rule.selectorText && !/^\s*(?::root|html|body|\*)\b/.test(rule.selectorText) && !tested(rule.selectorText)) unmatched.add(rule.selectorText.replace(/\s+/g, ' '));
    }
  };
  for (const sheet of doc.styleSheets) {
    try {
      visit(sheet.cssRules);
    } catch (e) {
      // a cross-origin sheet cannot be read; the app has none
    }
  }

  return {
    overflowX,
    lowContrast: worst(lowContrast, (r) => r.ratio, CAP),
    lowContrastCount: lowContrast.length,
    smallTargets: worst(smallTargets, (t) => t.w * t.h, CAP),
    smallTargetCount: smallTargets.length,
    unmatchedSelectors: [...unmatched],
    lightIslands: lightIslands.slice(0, CAP),
    lightIslandCount: lightIslands.length,
    truncated: truncated.slice(0, CAP),
    truncatedCount: truncated.length,
    literalPaint: literalPaint.slice(0, CAP),
    literalPaintCount: literalPaint.length,
    unknownGround,
    checked: { text: textChecked, targets: targetsChecked },
  };
})
