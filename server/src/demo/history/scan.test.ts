import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// The scan (FD-78, PM consult 53): the build's sources only. `tsconfig.build.json` builds `src/**/*.ts`, without
// `*.test.ts` and `fake-*.ts`; `ask/fake-world.ts` and `conversations/promises.race.worker.mjs` call recordOutbound too,
// and both are test code, so neither is read here.

const SRC = join(import.meta.dirname, '..', '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.startsWith('fake-') ? [path] : [];
  });
}

describe('who records an outbound message', () => {
  it('`recordOutbound(` only in conversations/core.ts, gate/gate.ts, wa/inbound.ts and demo/history/execute.ts', () => {
    const files = sources(SRC);
    // The scan reads the whole build, not a corner of it
    expect(files.length).toBeGreaterThan(300);
    expect(files.map((f) => relative(SRC, f))).not.toContain('ask/fake-world.ts');
    expect(files.map((f) => relative(SRC, f))).toContain('demo/history/execute.ts');
    const calling = files.filter((f) => readFileSync(f, 'utf8').includes('recordOutbound(')).map((f) => relative(SRC, f));
    expect(calling.sort()).toEqual(['conversations/core.ts', 'demo/history/execute.ts', 'gate/gate.ts', 'wa/inbound.ts']);
  });
});
