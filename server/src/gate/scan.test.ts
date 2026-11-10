import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every source file under server/src, read now, so a file added later is scanned too. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(path));
    else if (/\.(ts|mts|js|mjs)$/.test(entry.name) && !/\.test\.[a-z]+$/.test(entry.name)) out.push(path);
  }
  return out;
}

// The files that may reach for a provider: the gate sends through one; the registry builds them; the webhook reads a
// provider's identity to verify a status and never sends.
const ALLOWED = [['gate', 'gate.ts'], ['channels', 'registry.ts'], ['channels', 'webhooks.ts']].map((p) => p.join(sep));

// Any way to reach the registry's forChannel: a call, an optional call, a bracket, a reference kept for later, or a
// destructuring. An object literal that defines forChannel (a stub registry) is not a use.
const ASKS = [/(\.|\?\.|\[\s*['"`])forChannel\b/, /\{[^}]*\bforChannel\b[^}]*\}\s*=/];
const asksForProvider = (text: string): boolean => ASKS.some((p) => p.test(text));

describe('the one send path', () => {
  it('the scan sees every way of asking for a provider', () => {
    for (const use of [
      "deps.channels.forChannel('sms')",
      "deps.channels.forChannel?.('sms')",
      "deps.channels?.forChannel('sms')",
      "deps.channels['forChannel']('sms')",
      'deps.channels[`forChannel`]',
      'const { forChannel } = deps.channels;',
      'const { reload, forChannel: get } = deps.channels;',
      "const get = deps.channels.forChannel; get('sms')",
      "deps.channels.forChannel.call(deps.channels, 'sms')",
    ]) {
      expect(asksForProvider(use), use).toBe(true);
    }
    // A stub registry defines the function; it asks for nothing.
    expect(asksForProvider('const channels: ChannelRegistry = { forChannel: () => null, reload: () => {}, webhookSecret: () => null };')).toBe(false);
  });

  it('only the gate asks for a channel provider', () => {
    // Asserted first, so a moved or renamed gate cannot make the scan pass on nothing.
    expect(existsSync(join(SRC, 'gate', 'gate.ts'))).toBe(true);
    expect(asksForProvider(readFileSync(join(SRC, 'gate', 'gate.ts'), 'utf8'))).toBe(true);

    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(100);
    const askers = files
      .map((f) => relative(SRC, f))
      .filter((f) => !ALLOWED.includes(f))
      .filter((f) => asksForProvider(readFileSync(join(SRC, f), 'utf8')));
    expect(askers).toEqual([]);
  });

  it("the opt-out confirmation's exception is the opt-out handler's alone", () => {
    // sendOptOutConfirmation lets one message through to an opted-out address: only the handler may call it.
    const users = sources(SRC)
      .map((f) => relative(SRC, f))
      .filter((f) => /\bsendOptOutConfirmation\b/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(users.sort()).toEqual([join('gate', 'gate.ts'), join('gate', 'optOut.ts')]);
  });
});
