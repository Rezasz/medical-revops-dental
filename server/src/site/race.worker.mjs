// Worker for site/store.test.ts's and site/chat.test.ts's races: a second connection to the same database file, in its
// own thread, so two beacons or two chat posts really run at the same time. Node transforms the .ts sources (the test
// starts this worker with --experimental-transform-types); the hook maps `.js` import names back to `.ts`, as
// gate/race.worker.mjs does.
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

const { mode, file, clock, start } = workerData;
// This thread has its own clock module: the same instant as the test's.
setClockForTests(() => clock);
const db = openDb(file);
const log = pino({ level: 'silent' });

let run;
if (mode === 'beacon') {
  const { recordView } = await import('./store.ts');
  run = async () => ({ counted: recordView(db, workerData.pageId, workerData.ip, workerData.ua) });
} else {
  const { postChat } = await import('./chat.ts');
  const { createChannelRegistry } = await import('../channels/registry.ts');
  // The app's deps as the chat post reads them, with the app's own registry; the inbound chain's trigger hears
  // nothing (no assistant turn here).
  const deps = { env: workerData.env, db, log, assistantTrigger: { onInbound() {}, stop() {}, idle: async () => {} } };
  deps.channels = createChannelRegistry(deps);
  run = async () => {
    try {
      const r = postChat(deps, workerData.post);
      return { ok: r.ok, error: r.ok ? null : r.error };
    } catch (e) {
      return { ok: false, error: String(e && e.code ? e.code : e && e.name) };
    }
  };
}

parentPort.postMessage('ready');
// Both workers wait here until the main thread opens the gate, then start in the same instant.
Atomics.wait(new Int32Array(start), 0, 0);
const out = await run();
// The inbound chain's handlers run after the post's transaction: let them finish before the connection closes.
if (mode !== 'beacon') await (await import('../channels/inbound.ts')).inboundIdle();
db.close();
parentPort.postMessage(out);
