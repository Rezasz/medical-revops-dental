// Worker for events.test.ts's race: a second connection to the same database file, in its own thread, so two incoming
// events for one call really record at the same time. Node transforms the .ts sources; the hook maps `.js` import names
// back to `.ts`, as gate/race.worker.mjs does.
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
const { recordIncomingCall } = await import('./events.ts');

const { file, clock, callId, from, start } = workerData;
setClockForTests(() => clock);
const db = openDb(file);
const gate = new Int32Array(start);
parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(gate, 0, 0);
let out;
try {
  const r = recordIncomingCall(db, { call_id: callId, from, desk: 'busy' }, { llm: true });
  out = { created: r.created, id: r.call.id };
} catch (e) {
  out = { error: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
