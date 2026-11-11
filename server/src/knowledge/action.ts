// knowledge_lookup (FD-39, spec §6.6 "Knowledge"): the assistant's built-in read of the practice's own documents. Practice
// facts are public, so it runs on every tier and channel of a patient conversation, and never on an operations item.
// Document text reaches the model only inside a practice_document block (FD-92's wrapData), as data.

import { z } from 'zod';
import type { ActionDef } from '../actions/catalog.js';
import { HINTS } from '../actions/texts.js';
import { wrapData } from '../assistant/wrap.js';
import { searchKnowledge } from './store.js';

/** The heading line and the body, at most this many characters, inside the wrapper. */
const PASSAGE_MAX = 1200;
const RESULTS_MAX = 3;

const Input = z.strictObject({ query: z.string().trim().min(2).max(200) });

export interface KnowledgeResult {
  doc_id: number;
  title: string;
  out_of_date: boolean;
  passage: string;
}

export const knowledgeLookup: ActionDef<typeof Input, { results: KnowledgeResult[]; hint?: string }> = {
  name: 'knowledge_lookup',
  kind: 'read',
  description:
    "Look up the practice's own documents (hours, location and parking, policies, what to bring, after-care) with a short question. Answer only from the passages it returns; if none fits, do not guess.",
  input: Input,
  allowed: (c) => c.kind === 'patient',
  // A dry run is the same read: it writes nothing either way.
  async run(ctx, input) {
    const hits = searchKnowledge(ctx.deps.db, input.query, { limit: RESULTS_MAX });
    // No passage: FD-29's fixed hint, so the model offers a hand-off rather than guessing. Never a `say`, which would end
    // the turn with fixed text.
    if (hits.length === 0) return { ok: true, value: { results: [], hint: HINTS.not_found } };
    const results = hits.map((h) => {
      const text = (h.heading === null ? h.body : `${h.heading}\n${h.body}`).slice(0, PASSAGE_MAX);
      return { doc_id: h.doc_id, title: h.title, out_of_date: h.out_of_date, passage: wrapData('practice_document', text) };
    });
    return { ok: true, value: { results } };
  },
};
