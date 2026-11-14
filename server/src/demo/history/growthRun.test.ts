import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureLogger } from '../../../test/helpers.js';
import { openHistoryRig, SEED, type HistoryRig } from '../../../test/history-rig.js';
import type { RoleClient } from '../../connectors/client.js';
import type { ConnectorRegistry } from '../../connectors/registry.js';
import type { ConnectorRole } from '../../connectors/roles.js';
import type { DemoHistoryView } from '../../contracts.js';
import { generateHistory } from './run.js';

// The Growth frame of the run (FD-102): FD-74's visibility sync is the one sync history makes, once, before the context.
// The runs are made in a hook (a 28-day run is slower than the 7.5 s a new test may take), and the test reads what they left.

const DAYS = 28;
interface Call {
  role: string;
  tool: string;
}

/** The real registry with every call written down by role and tool; `fail` answers a role's calls with an error. */
function recording(real: ConnectorRegistry, calls: Call[], fail?: ConnectorRole): ConnectorRegistry {
  return {
    forRole<R extends ConnectorRole>(role: R): RoleClient<R> | null {
      const client = real.forRole(role);
      if (!client) return null;
      return {
        async call(tool, args, signal) {
          calls.push({ role, tool: String(tool) });
          if (role === fail) return { ok: false, code: 'unavailable' };
          return client.call(tool, args, signal);
        },
        listServerTools: (signal) => client.listServerTools(signal),
      } as RoleClient<R>;
    },
    status: () => real.status(),
    reload: () => real.reload(),
    close: () => real.close(),
  };
}

interface Outcome {
  view: DemoHistoryView;
  calls: Call[];
  asOf: string | null;
  lines: Record<string, unknown>[];
}

let rig: HistoryRig;
let never: Outcome;
let already: Outcome;
let failing: Outcome;

async function run(over: { fail?: ConnectorRole; asOf?: string } = {}): Promise<Outcome> {
  const logs = captureLogger();
  const calls: Call[] = [];
  const f = rig.fresh({ log: logs });
  try {
    if (over.asOf !== undefined) f.deps.db.prepare('UPDATE visibility_sync SET as_of = ? WHERE id = 1').run(over.asOf);
    f.deps.connectors = recording(f.deps.connectors, calls, over.fail);
    const view = await generateHistory(f.deps, { seed: SEED, days: DAYS, actor: { kind: 'system' } });
    const asOf = f.deps.db.prepare('SELECT as_of FROM visibility_sync WHERE id = 1').pluck().get() as string | null;
    return { view, calls, asOf, lines: logs.lines() };
  } finally {
    await f.cleanup();
  }
}

beforeAll(async () => {
  rig = await openHistoryRig({ growth: true });
  never = await run();
  already = await run({ asOf: '2026-11-09' });
  failing = await run({ fail: 'visibility' });
}, 180_000);
afterAll(async () => {
  await rig?.close();
});

describe('a growth run', () => {
  it('a run calls syncVisibility once when it never ran, and never when it has', () => {
    const visibility = (o: Outcome): string[] => o.calls.filter((c) => c.role === 'visibility').map((c) => c.tool);
    // Never ran: one sync, which reads the scores and the tracked questions once, and it comes before the context's first read
    expect(never.view.state).toBe('done');
    expect(visibility(never)).toEqual(['get_scores', 'list_tracked_queries']);
    expect(never.calls[0]).toEqual({ role: 'visibility', tool: 'get_scores' });
    expect(never.calls.some((c) => c.role === 'pms')).toBe(true);
    expect(never.asOf).not.toBeNull();

    // Has run (a snapshot is stored): the history makes no visibility call at all, and writes as before
    expect(already.view.state).toBe('done');
    expect(visibility(already)).toEqual([]);
    expect(already.asOf).toBe('2026-11-09');
    expect(already.view.counts.conversations).toBe(never.view.counts.conversations);

    // A sync that fails is logged by its class, once, and the history goes on to the same end
    expect(failing.view.state).toBe('done');
    expect(visibility(failing)).toEqual(['get_scores']);
    const logged = failing.lines.filter((l) => l.msg === 'visibility sync failed');
    expect(logged).toHaveLength(1);
    expect(Object.keys(logged[0] as Record<string, unknown>).filter((k) => !['level', 'time', 'pid', 'hostname', 'msg', 'err_class'].includes(k))).toEqual([]);
    expect(logged[0]?.err_class).toBe('unavailable');
    expect(failing.view.counts.conversations).toBe(never.view.counts.conversations);
  });
});
