// Worker for site/editor.test.ts's publish race (FD-68): a second connection to the same database file, in its own
// thread, so two publishes of one draft version really run at the same time. Same loader hook as race.worker.mjs.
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
const { publishPage } = await import('./editor.ts');

const { file, clock, start, pageId, draftVersion, actor } = workerData;
setClockForTests(() => clock);
const db = openDb(file);

parentPort.postMessage('ready');
// Both workers wait here until the main thread opens the gate, then start in the same instant.
Atomics.wait(new Int32Array(start), 0, 0);
let out;
try {
  const r = publishPage(db, pageId, draftVersion, actor);
  out = r.ok ? { ok: true, version: r.version } : { ok: false, code: r.code };
} catch (e) {
  out = { ok: false, code: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
