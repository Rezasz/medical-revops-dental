import { describe, expect, it } from 'vitest';
import { captureLogger } from '../../test/helpers.js';

// The adapter cannot be driven without a real phone; this only proves the pinned Baileys build
// loads under Node ESM and still exports every name the adapter imports.
describe('baileys adapter', () => {
  it('loads and builds a factory', async () => {
    const mod = await import('./baileys.js');
    expect(typeof mod.createBaileysFactory(captureLogger().log)).toBe('function');
    const b = await import('@whiskeysockets/baileys');
    expect(typeof b.default).toBe('function');
    expect(typeof b.useMultiFileAuthState).toBe('function');
    expect(typeof b.normalizeMessageContent).toBe('function');
    expect(typeof b.Browsers.ubuntu).toBe('function');
  }, 30_000);
});
