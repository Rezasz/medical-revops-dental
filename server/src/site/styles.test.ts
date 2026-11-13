import { describe, expect, it } from 'vitest';
import { SITE_CSS } from './styles.js';

describe("the site's stylesheet", () => {
  it("holds no URL other than 'self' paths, and no @import", () => {
    expect(SITE_CSS.length).toBeGreaterThan(2000);
    expect(SITE_CSS).not.toMatch(/@import/i);
    expect(SITE_CSS).not.toMatch(/@font-face/i);
    expect(SITE_CSS).not.toMatch(/\/\/|https?:|data:/i);
    for (const m of SITE_CSS.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) expect(m[2], m[0]).toMatch(/^\/assets\/site\/[a-z0-9/_.-]+$/);
    // Light by default, dark from the system's preference.
    expect(SITE_CSS).toMatch(/@media \(prefers-color-scheme: dark\)/);
    // No expression or behaviour hooks old browsers would run.
    expect(SITE_CSS).not.toMatch(/expression\(|behavior:|-moz-binding/i);
  });
});
