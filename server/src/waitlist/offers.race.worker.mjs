// Worker for offers.test.ts: a YES answered on a second connection to the same database file, in its own thread, so
// two claims really run at the same time. The test starts it before its rig, so loading the modules here overlaps the
// rig's setup; the database file, conversation, clock and env come by message once the offers exist. The hook maps the
// sources' `.js` import names back to `.ts` (as conversations/race.worker.mjs does) and compiles them with Node's own
// transform: the booking path reaches classes with parameter properties (crm/sync.ts, connectors/client.ts), which
// strip-only mode cannot load.
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parentPort } from 'node:worker_threads';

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
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
      const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), { mode: 'transform', sourceUrl: url });
      return { format: 'module', source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { setClockForTests } = await import('../lib/clock.ts');
const { openDb } = await import('../db/index.ts');
const { getConversation } = await import('../conversations/core.ts');
const { createConnectorRegistry } = await import('../connectors/registry.ts');
const { parseSettingsKey } = await import('../integrations/crypto.ts');
const { createOfferResponder } = await import('./offers.ts');

const { file, conversationId, clockMs, env, start } = await new Promise((resolve) => parentPort.once('message', resolve));
// The test's frozen practice time: this thread has its own copy of the clock module.
setClockForTests(() => clockMs);
const db = openDb(file);
const quiet = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, fatal() {}, child() { return quiet; } };
// Dentrix is the test's mock, reached over HTTP like the main thread reaches it.
const connectors = createConnectorRegistry({ db, env, settingsKey: parseSettingsKey(env.SETTINGS_KEY), log: quiet });
const deps = { db, env, log: quiet, connectors };
const responder = createOfferResponder(deps);
const c = getConversation(db, conversationId);
const gate = new Int32Array(start);

parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(gate, 0, 0);

let out;
try {
  const r = await responder.respond(c, ['YES'], { dryRun: false, signal: new AbortController().signal });
  out = r.handled ? { reply: r.reply } : { error: 'not_handled' };
} catch (e) {
  out = { error: String(e && e.code ? e.code : e && e.name) };
}
await connectors.close();
db.close();
parentPort.postMessage(out);
