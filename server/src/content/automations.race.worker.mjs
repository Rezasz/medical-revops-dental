// Worker for automations.test.ts's race (FD-76): a second connection to the same database file, in its own thread, so two
// runners really run the weekly tip at the same time. Same loader hook as site/race.worker.mjs.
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
const { runAutomations } = await import('./automations.ts');

const { file, clock, start } = workerData;
// This thread has its own clock module: the same instant as the test's.
setClockForTests(() => clock);
const db = openDb(file);
// The weekly tip needs neither a model nor a connector: the app's deps as the runner reads them are the database and a logger.
const deps = { db, log: pino({ level: 'silent' }) };

parentPort.postMessage('ready');
// Both workers wait here until the main thread opens the gate, then start in the same instant.
Atomics.wait(new Int32Array(start), 0, 0);
let out;
try {
  out = { ok: true, made: await runAutomations(deps, new Date(clock), new AbortController().signal) };
} catch (e) {
  out = { ok: false, code: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
