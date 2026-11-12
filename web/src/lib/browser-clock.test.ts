// Guards FD-126's site table: a time the server wrote is compared with serverNow(), so a read of the browser's clock
// outside these files is a new seam (the snooze popover in ThreadActions has no component test, so this is what holds
// its call to snoozeFromPicker(date, time) on the server's now).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
// Each file keeps the browser's clock on purpose; the reason is in the FD-126 report's site table.
const BROWSER_CLOCK = new Set([
  'lib/clock.ts', // learns the server's gap from the browser's own clock
  'lib/update.ts', // chunk-reload and build-check timers
  'features/inbox/model.ts', // a client id
  'features/staff/index.tsx', // the PIN lock: the server stamps it by the real clock
  'features/workflows/index.tsx', // the age of a fetch
  'features/workflows/useLiveData.ts', // the age of a fetch, and useBrowserNow
]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('the browser clock', () => {
  it('is read only where the server writes no time that is compared with it', () => {
    const readers = sources(SRC)
      .filter((f) => /new Date\(\s*\)|Date\.now\(\)/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f).split(sep).join('/'))
      .sort();
    expect(readers.filter((f) => !BROWSER_CLOCK.has(f))).toEqual([]);
    // The list does not outlive its reasons.
    expect([...BROWSER_CLOCK].filter((f) => !readers.includes(f))).toEqual([]);
  });
});
