// Worker for gate.test.ts's race: a second connection to the same database file, in its own thread, so two sends
// really decide at the same time. Node transforms the .ts sources (the test starts this worker with
// --experimental-transform-types: the gate's imports use parameter properties); the hook maps `.js` import names back
// to `.ts`, as conversations/race.worker.mjs does.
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
const { sendThroughGate } = await import('./gate.ts');

// sameKey: every worker sends each conversation's message with the same client_ref, as a retry from another process would.
const { file, conversationIds, clock, workflow, start, barrier, parties, sameKey } = workerData;
// This thread has its own clock module: the same instant as the test's, inside the send window.
setClockForTests(() => clock);
const db = openDb(file);
let sent = 0;
// The external provider is a stand-in that accepts every message; the store is the real one.
const provider = {
  channel: 'sms',
  integrationId: 0,
  from: '+16025550100',
  async send() {
    sent += 1;
    return { provider_message_id: `race_${workflow}_${sent}` };
  },
};
const deps = {
  env: { DATA_MODE: 'fictional' },
  db,
  log: pino({ level: 'silent' }),
  channels: { forChannel: (c) => (c === 'sms' ? provider : null), reload() {}, webhookSecret: () => null },
};
const gate = new Int32Array(start);
// [arrived, generation]: every worker waits here before each send, so each patient's two sends decide together.
const sync = new Int32Array(barrier);
function meet() {
  const generation = Atomics.load(sync, 1);
  if (Atomics.add(sync, 0, 1) === parties - 1) {
    Atomics.store(sync, 0, 0);
    Atomics.add(sync, 1, 1);
    Atomics.notify(sync, 1);
  } else {
    Atomics.wait(sync, 1, generation);
  }
}

parentPort.postMessage('ready');
// Both workers spin here until the main thread opens the gate, then start in the same instant.
Atomics.wait(gate, 0, 0);

// thrown: what the gate threw rather than decided; provider: the sends the provider was asked for.
const out = { sent: 0, blocked: 0, errors: [], thrown: [], provider: 0 };
for (const conversationId of conversationIds) {
  meet();
  try {
    const d = await sendThroughGate(deps, {
      conversationId,
      content: { body: 'Time for your cleaning.' },
      author: { kind: 'workflow', key: workflow },
      kind: 'proactive',
      workflow: { key: workflow, priority: workflow },
      ...(sameKey ? { client_ref: `same_${conversationId}` } : {}),
    });
    if (d.outcome === 'sent') out.sent += 1;
    else if (d.outcome === 'blocked') out.blocked += 1;
    else out.errors.push(`failed:${d.error}`);
  } catch (e) {
    const what = String(e && e.code ? e.code : e && e.name);
    out.errors.push(what);
    out.thrown.push(what);
  }
}
out.provider = sent;
db.close();
parentPort.postMessage(out);
