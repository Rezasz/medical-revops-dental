// Worker for offers.test.ts: a pick answered on a second connection to the same database file, in its own thread, so
// two bookings really run at the same time. Node strips the types of the .ts sources; the hook maps their `.js` import
// names back to `.ts` (as conversations/race.worker.mjs does; Node 22.18 or newer).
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
const { getConversation } = await import('../conversations/core.ts');
const { createCallbackResponder } = await import('./offers.ts');

const { file, conversationId, clockMs, start } = workerData;
// The test's frozen practice time: this thread has its own copy of the clock module.
setClockForTests(() => clockMs);
const db = openDb(file);
const quiet = { info() {}, warn() {}, error() {}, debug() {} };
// No Dentrix in this thread: a linked patient's note stays pending, which the test does not read.
const deps = { db, log: quiet, connectors: { forRole: () => null } };
const responder = createCallbackResponder(deps);
const c = getConversation(db, conversationId);
const gate = new Int32Array(start);

parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(gate, 0, 0);

let out;
try {
  const r = await responder.respond(c, ['1'], { dryRun: false, signal: new AbortController().signal });
  out = r.handled ? { reply: r.reply } : { error: 'not_handled' };
} catch (e) {
  out = { error: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
