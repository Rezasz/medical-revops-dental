import { ensureCrownCandidate } from './crown.js';
import { generateDentrixDataset } from './generate.js';
import type { MockContext, MockModule } from '../app.js';
import { mountMcpServer } from '../mcp.js';
import { registerPayPages } from './pay.js';
import { READ_TOOLS } from './read.js';
import { WRITE_TOOLS } from './write.js';

export { signIncompleteNote } from './write.js';

/** Writes the whole dataset in one transaction. Runs on first boot and after every `POST /admin/reset`. */
function seedDentrix(ctx: MockContext): void {
  const data = ensureCrownCandidate(generateDentrixDataset({ seed: ctx.env.MOCKS_SEED, today: ctx.today() }), ctx.today());
  const { store } = ctx;
  store.transaction(() => {
    store.put('practice', 'practice', data.practice);
    for (const p of data.providers) store.put('provider', p.id, p);
    for (const o of data.operatories) store.put('operatory', o.id, o);
    for (const b of data.blocks) store.put('block', b.id, b);
    for (const p of data.patients) store.put('patient', p.id, p);
    for (const a of data.appointments) store.put('appointment', a.id, a);
    for (const t of data.treatment_plans) store.put('treatment_plan', t.id, t);
    // one balance per patient, so the patient's id is its key
    for (const b of data.balances) store.put('balance', b.patient_id, b);
    for (const w of data.waitlist) store.put('waitlist', w.id, w);
    for (const d of data.documents) store.put('document', d.id, d);
    for (const n of data.incomplete_notes) store.put('incomplete_note', n.id, n);
  });
}

export const dentrixModule: MockModule = {
  name: 'dentrix',
  seed: seedDentrix,
  register(app, ctx) {
    // A store that already holds a practice keeps what it has (including staff-made changes); reset reseeds it.
    if (ctx.store.get('practice', 'practice') === null) seedDentrix(ctx);
    mountMcpServer(app, ctx, { path: '/mcp/dentrix', name: 'dentrix', token: ctx.token('dentrix'), tools: [...READ_TOOLS, ...WRITE_TOOLS] });
    registerPayPages(app, ctx);
  },
};
