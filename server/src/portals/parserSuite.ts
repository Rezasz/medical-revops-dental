import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { PortalSource } from '../contracts.js';
import { normalisePhone } from '../lib/phone.js';
import { formatPortalAgentRef, parsePortalAgentRef } from '../lib/portalRef.js';
import { parsers } from './parsers.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures');

/**
 * One parser test per captured sample in server/fixtures/<source>/*.json. With no sample the
 * suite is skipped and says why: such a run counts as open work, not as a pass (spec §7, §14).
 */
export function parserFixtureSuite(source: PortalSource): void {
  const dir = join(FIXTURES, source);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];

  if (files.length === 0) {
    describe.skip(`${source} parser (SKIPPED: no captured fixture yet in server/fixtures/${source})`, () => {
      it('parses every captured sample', () => {});
    });
    return;
  }

  describe(`${source} parser`, () => {
    for (const file of files) {
      it(`reads ${file}`, () => {
        const payload: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        const lead = parsers[source](payload);
        expect(lead, 'a captured lead sample must parse').not.toBeNull();
        expect(lead!.source).toBe(source);
        expect(lead!.external_id.trim()).not.toBe('');
        expect(normalisePhone(lead!.phone)).toBe(lead!.phone);
        // Written with formatPortalAgentRef, so LD-9 can match agents on it.
        if (lead!.portal_agent_ref) {
          const ref = parsePortalAgentRef(lead!.portal_agent_ref);
          expect(formatPortalAgentRef(ref)).toBe(lead!.portal_agent_ref);
        }
      });
    }
    it('returns null for a payload that is not a lead', () => {
      expect(parsers[source]({})).toBeNull();
      expect(parsers[source](null)).toBeNull();
      expect(parsers[source]('text')).toBeNull();
    });
  });
}
