import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

/**
 * Pure helpers of the planted-defect runner (run-plants.ts). A plant swaps one exact snippet of a
 * source file for a broken version and names the test that must notice. File and test paths are
 * relative to the repository root.
 */
export interface Plant {
  id: string;
  file: string;
  find: string;
  replace: string;
  test: string;
}
export type PlantOutcome = 'caught' | 'missed' | 'broken';

const plantSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    file: z.string().min(1),
    find: z.string().min(1),
    replace: z.string(),
    test: z.string().min(1),
  })
  .strict();

/** Reads a plants file: a JSON array of plants with unique ids. Throws on anything else. */
export function parsePlants(json: unknown): Plant[] {
  const plants = z.array(plantSchema).min(1).parse(json);
  const ids = new Set<string>();
  for (const plant of plants) {
    if (ids.has(plant.id)) throw new Error(`duplicate plant id: ${plant.id}`);
    ids.add(plant.id);
  }
  return plants;
}

// The subset of vitest's JSON reporter output the classifier reads (see fixtures/).
const reportSchema = z.object({
  testResults: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      message: z.string().optional(),
      assertionResults: z.array(
        z.object({
          fullName: z.string(),
          status: z.string(),
          failureMessages: z.array(z.string()).optional(),
        }),
      ),
    }),
  ),
});

// vitest 5 writes a failed `rejects` check as a plain `Error`, though it is an assertion: the code did not refuse. A
// failed `resolves` check stays out, because its promise may have rejected with a thrown error.
const REJECTS_RESOLVED = /^Error: promise resolved .* instead of rejecting/;

function isAssertionFailure(messages: readonly string[] | undefined): boolean {
  return (messages ?? []).some((m) => m.startsWith('AssertionError') || REJECTS_RESOLVED.test(m));
}

/**
 * caught: at least one test failed on an assertion. missed: tests ran and all passed. broken:
 * anything else — no usable report, zero tests collected, a file that failed without a failing test
 * (it did not load, or a beforeAll threw and its tests were skipped), or failures that are only
 * thrown errors (a TypeError says the plant broke the code, not that a test caught it).
 */
export function classifyVitestJson(report: unknown): { outcome: PlantOutcome; failing: string[] } {
  const parsed = reportSchema.safeParse(report);
  if (!parsed.success) return { outcome: 'broken', failing: [] };
  const files = parsed.data.testResults;
  const tests = files.flatMap((f) => f.assertionResults);
  const failed = tests.filter((t) => t.status === 'failed');
  const failing = failed.map((t) => t.fullName);
  if (failed.some((t) => isAssertionFailure(t.failureMessages))) return { outcome: 'caught', failing };
  const fileErrors = files.filter((f) => f.status === 'failed' && !f.assertionResults.some((t) => t.status === 'failed'));
  if (tests.length === 0 || failed.length > 0 || fileErrors.length > 0) {
    return { outcome: 'broken', failing: [...failing, ...fileErrors.map((f) => f.message ?? f.name)] };
  }
  return { outcome: 'missed', failing: [] };
}

/** Replaces the single occurrence of `find`; refuses when it occurs zero or several times. */
export function applyPlant(
  source: string,
  find: string,
  replace: string,
): { ok: true; text: string } | { ok: false; count: number } {
  const planted = applyPlantBytes(Buffer.from(source), find, replace);
  return planted.ok ? { ok: true, text: planted.bytes.toString() } : planted;
}

/**
 * The same on the file's bytes, so a BOM, CRLF line ends or bytes that are not UTF-8 come back
 * exactly as they were everywhere but the planted snippet.
 */
export function applyPlantBytes(
  source: Buffer,
  find: string,
  replace: string,
): { ok: true; bytes: Buffer } | { ok: false; count: number } {
  const needle = Buffer.from(find);
  let count = 0;
  let at = -1;
  for (let i = source.indexOf(needle); i !== -1; i = source.indexOf(needle, i + needle.length)) {
    count++;
    at = i;
  }
  if (count !== 1) return { ok: false, count };
  // Slicing, not String.replace, so "$&" or "$1" in a replacement stays literal.
  return {
    ok: true,
    bytes: Buffer.concat([source.subarray(0, at), Buffer.from(replace), source.subarray(at + needle.length)]),
  };
}

/** Which package's vitest runs a repo-relative test path, and the path inside that package. */
export function vitestInvocation(test: string): { pkg: 'server' | 'web'; path: string } | null {
  const parts = test.split('/');
  const [pkg, ...rest] = parts;
  if ((pkg !== 'server' && pkg !== 'web') || rest.length === 0) return null;
  // A segment starting with "-" would reach vitest as a flag ("server/--passWithNoTests").
  if (rest.some((p) => p === '' || p === '.' || p === '..' || p.startsWith('-'))) return null;
  return { pkg, path: rest.join('/') };
}

/**
 * The real path of a regular file named relative to the repository, or null when it is absolute,
 * climbs out with "..", is missing, is not a file, or resolves (through a symlink) outside the repo.
 */
export function resolveRepoFile(repoRoot: string, path: string): string | null {
  if (isAbsolute(path) || normalize(path).split(/[\\/]/).includes('..')) return null;
  const candidate = join(repoRoot, path);
  if (!existsSync(candidate)) return null;
  const root = realpathSync(repoRoot);
  const real = realpathSync(candidate);
  if (!real.startsWith(root + sep) || !statSync(real).isFile()) return null;
  return real;
}

/**
 * Replaces the capture root in a captured vitest report with "<repo>": first its file URL form
 * ("file:///Users/…/Dental%20LeadDeck/…" → "file:///<repo>"), then its plain form. Nothing else
 * changes, so the report stays the one vitest wrote.
 */
export function scrubCaptureRoot(text: string, captureRoot: string): string {
  const root = captureRoot.replace(/[\\/]+$/, '');
  const url = pathToFileURL(root).href;
  return text.split(url).join('file:///<repo>').split(root).join('<repo>');
}

export interface PlantRow {
  id: string;
  outcome: PlantOutcome;
  failing: string[];
}

/** The part of `process` the runner listens on, so tests can hand it a plain EventEmitter. */
export type StopSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
export interface SignalSource {
  on(event: StopSignal, listener: () => void): unknown;
  off(event: StopSignal, listener: () => void): unknown;
}
// SIGHUP: the terminal running the plants closed.
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export interface RunnerDeps {
  repoRoot: string;
  /** A folder for the JSON reports; the caller creates and removes it. */
  scratch: string;
  /** Runs one test with its package's vitest and the JSON reporter writing to `reportPath`. */
  runVitest(invocation: { pkg: 'server' | 'web'; path: string }, reportPath: string): Promise<void>;
  signals: SignalSource;
  /** Called after the planted file is restored on SIGINT, SIGTERM or SIGHUP; the real runner exits here. */
  onSignal(signal: StopSignal): void;
  log?(line: string): void;
}

function readReport(path: string): unknown {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

type Checked = { plant: Plant; file: string; test: { pkg: 'server' | 'web'; path: string } } | PlantRow;

function check(plant: Plant, repoRoot: string): Checked {
  const broken = (reason: string): PlantRow => ({ id: plant.id, outcome: 'broken', failing: [reason] });
  const test = vitestInvocation(plant.test);
  if (!test) return broken(`test is not a plain path under server/ or web/: ${plant.test}`);
  if (!resolveRepoFile(repoRoot, plant.test)) return broken(`no such test file in the repo: ${plant.test}`);
  const file = resolveRepoFile(repoRoot, plant.file);
  if (!file) return broken(`no such file in the repo: ${plant.file}`);
  return { plant, file, test };
}

/**
 * Runs every distinct test once with no plant (it must pass, or its plants are broken: "baseline
 * red"), then each plant: apply, run its test, classify, restore. A plant counts as caught only
 * against a green baseline, so a test that was already failing cannot vouch for a plant. SIGINT,
 * SIGTERM and SIGHUP restore the planted file before `onSignal`.
 */
export async function runPlants(plants: readonly Plant[], deps: RunnerDeps): Promise<PlantRow[]> {
  let restore: (() => void) | null = null;
  // One listener per signal, bound to its name: the signal comes from the listener, not its argument.
  const listeners = SIGNALS.map((signal) => [signal, () => interrupted(signal)] as const);
  const unlisten = (): void => {
    for (const [signal, listener] of listeners) deps.signals.off(signal, listener);
  };
  const interrupted = (signal: StopSignal): void => {
    restore?.();
    restore = null;
    unlisten();
    deps.onSignal(signal);
  };
  for (const [signal, listener] of listeners) deps.signals.on(signal, listener);
  try {
    const checked = plants.map((plant) => check(plant, deps.repoRoot));
    const baseline = new Map<string, boolean>();
    for (const item of checked) {
      if (!('plant' in item) || baseline.has(item.plant.test)) continue;
      deps.log?.(`baseline ${item.plant.test} …`);
      const report = join(deps.scratch, `baseline-${baseline.size}.json`);
      await deps.runVitest(item.test, report);
      baseline.set(item.plant.test, classifyVitestJson(readReport(report)).outcome === 'missed');
    }

    const rows: PlantRow[] = [];
    for (const [index, item] of checked.entries()) {
      if (!('plant' in item)) {
        rows.push(item);
        continue;
      }
      const { plant, file, test } = item;
      if (!baseline.get(plant.test)) {
        rows.push({ id: plant.id, outcome: 'broken', failing: ['baseline red'] });
        continue;
      }
      const original = readFileSync(file);
      const planted = applyPlantBytes(original, plant.find, plant.replace);
      if (!planted.ok) {
        rows.push({ id: plant.id, outcome: 'broken', failing: [`find occurs ${planted.count} times in ${plant.file}`] });
        continue;
      }
      deps.log?.(`plant ${plant.id} …`);
      const report = join(deps.scratch, `plant-${index}.json`);
      restore = () => writeFileSync(file, original);
      try {
        writeFileSync(file, planted.bytes);
        await deps.runVitest(test, report);
      } finally {
        restore?.();
        restore = null;
      }
      const json = readReport(report);
      rows.push(json === undefined
        ? { id: plant.id, outcome: 'broken', failing: ['vitest wrote no readable report'] }
        : { id: plant.id, ...classifyVitestJson(json) });
    }
    return rows;
  } finally {
    unlisten();
  }
}
