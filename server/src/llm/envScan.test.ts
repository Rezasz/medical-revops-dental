import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// FD-83: the LLM keys live in the integrations store, seeded once from env at boot. Only the env schema and the seed
// may name the four variables, so no other code can read a key, a provider or a model from env again. Test files are
// out of scope: they set env to boot a seed.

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

// Written out whole: the scan reads names, in code, strings and comments alike.
const NAMES = /\b(OPENAI_API_KEY|DEEPINFRA_API_KEY|LLM_PROVIDER|LLM_MODEL)\b/;
const ALLOWED = ['env.ts', ['llm', 'keys.ts'].join(sep)];

describe('the LLM env variables', () => {
  it('only env.ts and llm/keys.ts name the LLM env variables', () => {
    const files = sources(SRC).map((f) => relative(SRC, f));
    expect(files.length).toBeGreaterThan(100);
    // The scan finds the two files that must name them, so a broken pattern cannot pass.
    for (const file of ALLOWED) expect(NAMES.test(readFileSync(join(SRC, file), 'utf8')), file).toBe(true);
    const naming = files.filter((f) => !ALLOWED.includes(f) && NAMES.test(readFileSync(join(SRC, f), 'utf8')));
    expect(naming).toEqual([]);
  });
});
