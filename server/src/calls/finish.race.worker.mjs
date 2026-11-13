// Worker for finish.test.ts's race: a second connection to the same database file, in its own thread, so an ended
// status and the sweep really finish one call at the same time. As events.race.worker.mjs.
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
const { finishCall, sweepLostCalls } = await import('./finish.ts');

const { file, clock, callId, role, start } = workerData;
setClockForTests(() => clock);
const db = openDb(file);
const deps = { db, log: pino({ level: 'silent' }), env: { DATA_MODE: 'fictional' } };
// One handler that counts: the main thread reads how many times the end ran here.
let ran = 0;
const handlers = [{ key: 'count', run: async () => void (ran += 1) }];
const gate = new Int32Array(start);
parentPort.postMessage('ready');
Atomics.wait(gate, 0, 0);
let out;
try {
  if (role === 'status') {
    const call = await finishCall(deps, callId, { end_reason: 'completed', duration_s: 42 }, handlers);
    out = { ended: call ? [call.id] : [], ran };
  } else {
    out = { ended: await sweepLostCalls(deps, handlers), ran };
  }
} catch (e) {
  out = { error: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
