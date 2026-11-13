// The site's pages as practice knowledge (FD-67): each published, unarchived page is one document with source
// 'website', its body the page's plain text (sections.ts plainText, one Markdown heading per section). The page row
// holds its document's id, so a changed path keeps one document. The knowledge API reads these but never edits or
// deletes them (knowledge/routes.ts). Nothing here logs.

import type { Db } from '../db/core.js';
import { createDoc, deleteDoc, updateDoc } from '../knowledge/store.js';
import { nowIso } from '../lib/clock.js';
import { PageContentSchema, plainText } from './sections.js';

/** How often the knowledge page asks for a website document's review: the page is the source, so yearly. */
const REVIEW_EVERY_DAYS = 365;

interface PageLink {
  nav_label: string;
  path: string;
  published: string | null;
  archived: number;
  knowledge_doc_id: number | null;
}

/**
 * Brings a page's website document in line with its published version, in one transaction: written or replaced when
 * the page is published and not archived ('synced'), deleted otherwise ('removed'). 'full' when the knowledge limits
 * leave no room; the page then has no document.
 */
export function syncSiteKnowledge(db: Db, pageId: number): 'synced' | 'removed' | 'full' {
  return db
    .transaction((): 'synced' | 'removed' | 'full' => {
      const page = db.prepare('SELECT nav_label, path, published, archived, knowledge_doc_id FROM site_pages WHERE id = ?').get(pageId) as PageLink | undefined;
      if (!page) return 'removed';
      const link = (docId: number | null) => db.prepare('UPDATE site_pages SET knowledge_doc_id = ?, updated_at = ? WHERE id = ?').run(docId, nowIso(), pageId);
      const parsed = page.published === null ? null : PageContentSchema.safeParse(JSON.parse(page.published));
      if (page.archived === 1 || !parsed?.success) {
        if (page.knowledge_doc_id !== null) {
          deleteDoc(db, page.knowledge_doc_id);
          link(null);
        }
        return 'removed';
      }
      const doc = {
        title: `Website: ${page.nav_label}`,
        source: 'website' as const,
        source_name: page.path,
        body: plainText(parsed.data),
        enabled: true,
        review_every_days: REVIEW_EVERY_DAYS,
      } as const;
      if (page.knowledge_doc_id !== null) {
        const updated = updateDoc(db, page.knowledge_doc_id, doc);
        if (updated === 'full') return 'full';
        if (updated !== 'not_found') return 'synced';
      }
      const created = createDoc(db, doc, null);
      if (created === 'full') return 'full';
      link(created.id);
      return 'synced';
    })
    .immediate();
}
