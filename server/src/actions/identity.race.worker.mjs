// Worker for identity.test.ts: a second connection to the same database file, in its own thread, so two identity
// checks really run at the same time. Node strips the types of the .ts sources; the hook maps their `.js` import names
// back to `.ts` (Node 22.18 or newer, as conversations/race.worker.mjs).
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

const { openDb } = await import('../db/index.ts');
const { setClockForTests } = await import('../lib/clock.ts');
const { verifyIdentity } = await import('./identity.ts');

const { file, work, start, clockMs } = workerData;
// The test's frozen practice clock, so both threads read the same practice day.
setClockForTests(() => clockMs);
const db = openDb(file);
const gate = new Int32Array(start);

parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(gate, 0, 0);

const out = { results: [], errors: [] };
for (const w of work) {
  try {
    const r = verifyIdentity({ db }, w.conversationId, w.claim);
    out.results.push(r.ok ? 'ok' : r.error);
  } catch (e) {
    out.errors.push(String(e && e.code ? e.code : e && e.constructor ? e.constructor.name : e));
  }
}
db.close();
parentPort.postMessage(out);
