// Worker for sync.test.ts's race: a second connection to the same database file, in its own thread, as another
// process would be, storing one page of reviews and opening the approval item for one at the same time. Node
// transforms the .ts sources; the hook maps `.js` import names back to `.ts`, as gate/race.worker.mjs does.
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
const { requestApproval } = await import('../exceptions/approvals.ts');
const { storeReviewPage } = await import('./store.ts');

const { file, clock, reviews, nextSeq, externalId, start } = workerData;
setClockForTests(() => clock);
const db = openDb(file);
parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(new Int32Array(start), 0, 0);
let out;
try {
  const { added } = storeReviewPage(db, reviews, nextSeq);
  const id = db.prepare("SELECT id FROM reviews WHERE platform = 'google' AND external_id = ?").pluck().get(externalId);
  const item = requestApproval(db, 'review_reply', { ref: String(id), title: '2★ review on Google', patient_id: null, preview: [] }, { kind: 'system' });
  out = { added: added.length, item: item.id };
} catch (e) {
  out = { error: String(e && e.code ? e.code : e && e.name) };
}
db.close();
parentPort.postMessage(out);
