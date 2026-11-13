// Worker for post.test.ts's race: a second connection to the same database file and its own connector client, in its
// own thread, so two posts of one review really run at the same time. Node transforms the .ts sources; the hook maps
// `.js` import names back to `.ts`, as gate/race.worker.mjs does.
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
const { createConnectorRegistry } = await import('../connectors/registry.ts');
const { parseSettingsKey } = await import('../integrations/crypto.ts');
const { postReviewReply } = await import('./post.ts');

const { file, clock, env, reviewId, body, staffId, clientRef, start } = workerData;
setClockForTests(() => clock);
const db = openDb(file);
const quiet = () => {};
const log = { trace: quiet, debug: quiet, info: quiet, warn: quiet, error: quiet, fatal: quiet, child: () => log };
const connectors = createConnectorRegistry({ db, env, settingsKey: parseSettingsKey(env.SETTINGS_KEY), log });
parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(new Int32Array(start), 0, 0);
let out;
try {
  const view = await postReviewReply({ db, env, log, connectors }, reviewId, body, { kind: 'staff', id: staffId }, clientRef, AbortSignal.timeout(10_000));
  out = { state: view.state };
} catch (e) {
  out = { error: String(e && e.code ? e.code : e && e.name) };
}
await connectors.close();
db.close();
parentPort.postMessage(out);
