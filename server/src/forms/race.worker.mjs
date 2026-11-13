// Worker for forms/submit.test.ts's race: a second connection to the same database file, in its own thread, so two
// submissions from one number really run at the same time. Node transforms the .ts sources (the test starts this
// worker with --experimental-transform-types); the hook maps `.js` import names back to `.ts`, as site/race.worker.mjs
// does. Only the submission's transaction runs here: the text after it is not part of the race.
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
const { formByKey } = await import('./store.ts');
const { takeSubmission } = await import('./submit.ts');

const { file, clock, start } = workerData;
// This thread has its own clock module: the same instant as the test's.
setClockForTests(() => clock);
const db = openDb(file);
const deps = { env: workerData.env, db, log: pino({ level: 'silent' }) };

parentPort.postMessage('ready');
// Both workers wait here until the main thread opens the gate, then start in the same instant.
Atomics.wait(new Int32Array(start), 0, 0);
let out;
try {
  const r = takeSubmission(deps, formByKey(db, workerData.key), workerData.values, { ip: workerData.ip, page_id: null });
  out = { ok: r.ok, error: r.ok ? null : r.code };
} catch (e) {
  out = { ok: false, error: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
