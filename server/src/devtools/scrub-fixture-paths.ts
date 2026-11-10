/**
 * Run once on freshly captured vitest reports before committing them under fixtures/: replaces the
 * capture root (the worktree vitest ran in) with "<repo>", in its plain and file URL forms, and
 * changes nothing else.
 *
 *   pnpm --filter server build
 *   node server/dist/devtools/scrub-fixture-paths.js "$(pwd)" server/src/devtools/fixtures/*.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { scrubCaptureRoot } from './plants.js';

const [root, ...files] = process.argv.slice(2);
if (!root || files.length === 0) {
  console.error('usage: node server/dist/devtools/scrub-fixture-paths.js <capture-root> <report.json>...');
  process.exitCode = 2;
} else {
  for (const file of files) {
    const before = readFileSync(file, 'utf8');
    const after = scrubCaptureRoot(before, root);
    if (after !== before) writeFileSync(file, after);
    console.log(`${file}: ${after === before ? 'unchanged' : 'scrubbed'}`);
  }
}
