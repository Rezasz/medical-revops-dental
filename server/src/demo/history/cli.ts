import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createLogger, createStubServices } from '../../app.js';
import type { HistoryBlock } from '../../contracts.js';
import { initSettings, openDb } from '../../db/index.js';
import type { AppDeps } from '../../deps.js';
import { loadEnvOrExit } from '../../env.js';
import { loadDemoOffset } from '../../practice/demoTime.js';
import { wireServices } from '../../services.js';
import { DEFAULT_DAYS, MAX_DAYS, MIN_DAYS } from './mix.js';
import { generateHistory, HistoryBlockedError, historyState } from './run.js';

// The history from the command line (FD-78): `pnpm --filter server demo:history [--days N] [--seed N]`, run after the build
// (`node dist/demo/history/cli.js`). It opens the install's own database, so it is for an app that is stopped: the app that
// serves the pages would not know a run is going. The practice mirror must be synced, which the app does at its first boot.
// It prints the state and the row counts, never a name, a number or text.

export type HistoryArgs = { ok: true; days: number; seed: number | null } | { ok: false; error: string };

const SEED_MAX = 4_294_967_295;
export const USAGE = `usage: demo:history [--days ${MIN_DAYS}-${MAX_DAYS}] [--seed 0-${SEED_MAX}]`;

/** `--days N` and `--seed N` (each also as `--flag=N`), each at most once; anything else is refused. A seed left out is the install's DEMO_HISTORY_SEED. */
export function parseHistoryArgs(argv: readonly string[]): HistoryArgs {
  const found = new Map<string, number>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (flag !== '--days' && flag !== '--seed') return { ok: false, error: flag.startsWith('--') ? `unknown option ${flag}` : 'unexpected argument' };
    if (found.has(flag)) return { ok: false, error: `${flag} was given twice` };
    const value = eq === -1 ? argv[(i += 1)] : arg.slice(eq + 1);
    const rule = flag === '--days' ? `--days must be a whole number from ${MIN_DAYS} to ${MAX_DAYS}` : `--seed must be a whole number from 0 to ${SEED_MAX}`;
    if (value === undefined || !/^\d{1,10}$/.test(value)) return { ok: false, error: rule };
    const n = Number(value);
    if (flag === '--days' ? n < MIN_DAYS || n > MAX_DAYS : n > SEED_MAX) return { ok: false, error: rule };
    found.set(flag, n);
  }
  return { ok: true, days: found.get('--days') ?? DEFAULT_DAYS, seed: found.get('--seed') ?? null };
}

const WHY: Record<HistoryBlock, string> = {
  not_fictional: 'DATA_MODE is not fictional',
  disabled: 'DEMO_HISTORY is off',
  no_pms: 'no practice-system connector is set up',
  mirror_empty: 'the practice mirror is empty: start the app once and let its first sync finish',
  generated: 'the history was already generated',
  running: 'a history is already running',
  night_running: 'a night is playing',
  reset_running: 'a demo reset is running',
};

const out = (text: string): void => void process.stdout.write(`${text}\n`);
const err = (text: string): void => void process.stderr.write(`${text}\n`);

/** Exit code: 0 when the history is done, 1 when it could not start or did not finish, 2 for arguments it refuses. */
export async function runHistoryCli(argv: readonly string[]): Promise<number> {
  const args = parseHistoryArgs(argv);
  if (!args.ok) {
    err(`${args.error}\n${USAGE}`);
    return 2;
  }
  const env = loadEnvOrExit();
  const log = createLogger(env);
  const db = openDb(join(env.DATA_DIR, 'lead-desk.sqlite'));
  loadDemoOffset(db);
  initSettings(db, { llm_provider: env.LLM_PROVIDER, llm_model: env.LLM_MODEL });
  const deps: AppDeps = { env, db, log, ...createStubServices() };
  wireServices(deps);
  try {
    const before = historyState(db);
    if (before.done_through !== null && before.state !== 'done') out(`resuming after ${before.done_through}: the stored seed and window are used, whatever --days and --seed say`);
    const view = await generateHistory(deps, { seed: args.seed ?? env.DEMO_HISTORY_SEED, days: args.days, actor: { kind: 'system' } });
    out(`state ${view.state}${view.error_class ? ` (${view.error_class})` : ''}: ${view.days ?? '?'} days, ${view.from ?? '?'} to ${view.to ?? '?'}, done through ${view.done_through ?? 'none'}`);
    out(
      Object.entries(view.counts)
        .map(([k, v]) => `${k} ${v}`)
        .join(', '),
    );
    return view.state === 'done' ? 0 : 1;
  } catch (e) {
    if (e instanceof HistoryBlockedError) err(`demo history is blocked: ${WHY[e.reason]}`);
    else err(`demo history failed: ${e instanceof Error ? e.constructor.name : 'Error'}`);
    return 1;
  } finally {
    await deps.connectors.close().catch(() => {});
    db.close();
  }
}

// Run as `node dist/demo/history/cli.js`; importing it (the tests) runs nothing.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runHistoryCli(process.argv.slice(2));
}
