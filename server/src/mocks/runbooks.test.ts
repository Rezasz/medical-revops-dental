import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MOCK_MODULES } from './modules.js';

// A person following a runbook copies its `dotenv` block into `.env`. The real mocks process refuses to boot when a
// module's declared secret is missing or short (app.ts), and the harness that generates them for tests does not run for
// that person: so a module added after a runbook was written breaks the runbook without any other test noticing.

const DOCS = fileURLToPath(new URL('../../../docs/', import.meta.url));

function dotenvBlocks(file: string): string[][] {
  const text = readFileSync(join(DOCS, file), 'utf8');
  return [...text.matchAll(/^```dotenv\n([\s\S]*?)^```$/gm)].map((m) =>
    (m[1] ?? '')
      .split('\n')
      .map((l) => /^([A-Z][A-Z0-9_]*)=/.exec(l.trim())?.[1])
      .filter((n): n is string => n !== undefined),
  );
}

describe('the runbooks', () => {
  it("every runbook's dotenv block names every secret a mock module declares", () => {
    const declared = [...new Set(MOCK_MODULES.flatMap((m) => m.secrets ?? []))];
    // The list must hold the secrets: an empty one would let every block pass.
    expect(declared).toEqual(expect.arrayContaining(['MOCK_SMS_API_KEY', 'MOCK_VOICE_API_KEY', 'MOCK_VOICE_WEBHOOK_SECRET', 'MOCKS_SIMULATOR_TOKEN']));

    const runbooks = readdirSync(DOCS).filter((f) => /^demo-.*\.md$/.test(f));
    expect(runbooks.length, 'docs/demo-*.md runbooks found').toBeGreaterThan(0);
    const missing: string[] = [];
    for (const file of runbooks) {
      const blocks = dotenvBlocks(file);
      expect(blocks.length, `${file} has a dotenv block`).toBeGreaterThan(0);
      for (const names of blocks) for (const name of declared) if (!names.includes(name)) missing.push(`${file}: ${name}`);
    }
    expect(missing).toEqual([]);
  });
});
