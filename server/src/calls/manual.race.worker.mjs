// Worker for manual.test.ts's race: a hand-logged call written on a second connection to the same database file, in its
// own thread, so two requests with one client_ref really run at the same time. As callback.race.worker.mjs.
import { registerHooks } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';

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

const { setClockForTests } = await import('../lib/clock.ts');
const { openDb } = await import('../db/index.ts');
const { logManualCall } = await import('./manual.ts');

const { file, clockMs, input, staffId, start } = workerData;
setClockForTests(() => clockMs);
const db = openDb(file);
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const deps = { db, log: quiet };
const gate = new Int32Array(start);

parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(gate, 0, 0);

let out;
try {
  const r = logManualCall(deps, input, { kind: 'staff', id: staffId });
  out = { id: r.call.id, created: r.created };
} catch (e) {
  out = { error: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
