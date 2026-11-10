/**
 * Planted-defect runner for security-critical tasks. Reviewers only, from the repository root of a
 * throwaway worktree:
 *
 *   pnpm --filter server build && node server/dist/devtools/run-plants.js plants/<area>.plants.json
 *
 * It runs every named test once unplanted (each must pass), then for each plant applies the defect,
 * runs the test with its package's vitest, classifies the JSON report and restores the file — also
 * on Ctrl-C, SIGTERM or a closed terminal (SIGHUP). Exit 1 when any plant is missed or broken.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePlants, runPlants, type PlantRow } from './plants.js';

function printTable(rows: readonly PlantRow[]): void {
  const idWidth = Math.max(2, ...rows.map((r) => r.id.length));
  console.log(`${'id'.padEnd(idWidth)} | outcome | failing tests`);
  console.log(`${'-'.repeat(idWidth)}-|---------|--------------`);
  for (const row of rows) {
    console.log(`${row.id.padEnd(idWidth)} | ${row.outcome.padEnd(7)} | ${row.failing.join('; ') || '—'}`);
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const file = argv[0];
  if (!file) {
    console.error('usage: node server/dist/devtools/run-plants.js <plants.json>');
    return 2;
  }
  const plants = parsePlants(JSON.parse(readFileSync(file, 'utf8')));
  const repoRoot = realpathSync(process.cwd());
  const scratch = mkdtempSync(join(tmpdir(), 'plants-'));
  let child: ChildProcess | null = null;
  try {
    const rows = await runPlants(plants, {
      repoRoot,
      scratch,
      signals: process,
      log: (line) => console.error(line),
      runVitest: (inv, reportPath) =>
        new Promise<void>((resolve) => {
          child = spawn(
            'pnpm',
            ['--filter', inv.pkg, 'exec', 'vitest', 'run', inv.path, '--reporter=json', `--outputFile=${reportPath}`],
            { cwd: repoRoot, stdio: 'ignore' },
          );
          child.on('error', () => resolve());
          child.on('close', () => resolve());
        }),
      onSignal: (signal) => {
        // The planted file is already restored; stop the test run, drop the reports, then die of
        // the same signal so the shell sees an interrupted run.
        child?.kill(signal);
        rmSync(scratch, { recursive: true, force: true });
        process.kill(process.pid, signal);
      },
    });
    printTable(rows);
    return rows.every((r) => r.outcome === 'caught') ? 0 : 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

process.exitCode = await main(process.argv.slice(2));
