// Worker for promises.test.ts and routes/teams.test.ts: a second connection to the same database file, in its own
// thread, so two writers really run at the same time. Node strips the types of the .ts sources; the hook maps their
// `.js` import names back to `.ts` (see race.worker.mjs for the Node version it needs).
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
const { recordOutbound, updateConversation } = await import('./core.ts');
const { sweepPromises } = await import('./promises.ts');

const { file, start, mode, rounds, ids, staffId, clockMs, teams } = workerData;
// Loaded before the gate, so the import time is not part of the race. Only the delete mode needs the route module.
const deleteTeam = mode === 'delete' ? (await import('../routes/teams.ts')).deleteTeam : null;
if (typeof clockMs === 'number') setClockForTests(() => clockMs);
const db = openDb(file);
const gate = new Int32Array(start);

parentPort.postMessage('ready');
// Every worker spins here until the main thread opens the gate, then they start in the same instant.
Atomics.wait(gate, 0, 0);

const out = { swept: 0, errors: [], deleted: [], assigned: [], refused: [] };
const code = (e) => String(e && e.code ? e.code : e && e.message);

if (mode === 'sweep') {
  for (let i = 0; i < rounds; i++) {
    try {
      out.swept += sweepPromises(db, new Date(clockMs));
    } catch (e) {
      out.errors.push(code(e));
    }
  }
} else if (mode === 'reply') {
  for (const id of ids) {
    try {
      recordOutbound(db, id, { body: 'reply', author: { kind: 'staff', id: staffId }, delivery: 'sent' });
    } catch (e) {
      out.errors.push(code(e));
    }
  }
} else if (mode === 'delete') {
  // teams: [{ teamId }]; one delete each
  for (const t of teams) {
    try {
      out.deleted.push({ teamId: t.teamId, result: deleteTeam(db, t.teamId, { kind: 'system' }) });
    } catch (e) {
      out.errors.push(code(e));
    }
  }
} else if (mode === 'assign') {
  // teams: [{ teamId, conversationId }]; each conversation is assigned to its team
  for (const t of teams) {
    try {
      updateConversation(db, t.conversationId, { team_id: t.teamId }, { kind: 'system' });
      out.assigned.push(t.teamId);
    } catch (e) {
      out.refused.push({ teamId: t.teamId, code: code(e) });
    }
  }
}
db.close();
parentPort.postMessage(out);
