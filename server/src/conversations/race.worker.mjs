// Worker for race.test.ts: a second connection to the same database file, in its own thread, so two writers really
// run at the same time. Node strips the types of the .ts sources; the hook maps their `.js` import names back to `.ts`.
// Needs Node 22.18 or newer (the root `engines`): `module.registerHooks` arrived in 22.15 and type stripping is on by
// default only from 22.18, so on an older Node this file fails at setup, before any assertion.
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
const { recordInbound, openOperationsItem, openPatientConversation } = await import('./core.ts');

const { file, rounds, start, address, mode } = workerData;
const db = openDb(file);
const gate = new Int32Array(start);

parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(gate, 0, 0);

const out = { created: 0, duplicates: 0, opened: 0, errors: [] };
for (let i = 0; i < rounds; i++) {
  try {
    if (mode === 'open') {
      // both workers open the same address with no message: exactly one of them creates the thread
      const o = openPatientConversation(db, { channel: 'sms', address, patient_id: null }, { kind: 'workflow', key: 'recall' });
      if (o.created) out.created += 1;
      continue;
    }
    const r = recordInbound(db, { channel: 'sms', address, body: 'hi', provider_message_id: `prov-${i}` });
    if (r.created) out.created += 1;
    if (r.duplicate) out.duplicates += 1;
    const o = openOperationsItem(db, { ops_type: 'exception', ops_ref: `ref-${i}`, title: 'Item', payload: {} }, { kind: 'system' });
    if (o.created) out.opened += 1;
  } catch (e) {
    out.errors.push(String(e && e.code ? e.code : e && e.message));
  }
}
db.close();
parentPort.postMessage(out);
