// Worker for content/store.test.ts's races: a second connection to the same database file, in its own thread, so two
// approvals, or an edit and an approval, of one item really run at the same time. Node transforms the .ts sources (the
// test starts this worker with --experimental-transform-types); the hook maps `.js` import names back to `.ts`, as
// site/race.worker.mjs does.
import { registerHooks } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { pino } from 'pino';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.{1,2}\//.test(specifier) && specifier.endsWith('.js')) {
      try {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      } catch {
        // not a TypeScript source: fall through
      }
    }
    return nextResolve(specifier, context);
  },
});

const { openDb } = await import('../db/index.ts');
const { setClockForTests } = await import('../lib/clock.ts');

const { mode, file, clock, start, id, version, staffId } = workerData;
// This thread has its own clock module: the same instant as the test's.
setClockForTests(() => clock);
const db = openDb(file);
const log = pino({ level: 'silent' });
const actor = { kind: 'staff', id: staffId };

let run;
if (mode === 'approve') {
  const { approveContent } = await import('./approval.ts');
  // No featured patient: the approval reads no connector.
  const deps = { db, log, connectors: { forRole: () => null } };
  run = async () => (await approveContent(deps, id, version, actor, AbortSignal.timeout(10_000), { closeItem: true })).status;
} else {
  const { updateItem } = await import('./store.ts');
  run = async () => updateItem(db, id, workerData.input, actor).status;
}

parentPort.postMessage('ready');
// Both workers wait here until the main thread opens the gate, then start in the same instant.
Atomics.wait(new Int32Array(start), 0, 0);
let out;
try {
  out = { status: await run() };
} catch (e) {
  out = { error: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
