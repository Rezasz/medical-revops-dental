// FD-76's weekly tips, pure: the fixed copy must pass FD-75's content check on its own, so no automation ever makes a
// tip with a hit. The limits are written here as literals, never read from the module.
import { describe, expect, it } from 'vitest';
import { contentHits } from './check.js';
import { ORAL_HEALTH_TIPS } from './tips.js';

describe('the oral-health tips', () => {
  it("52 distinct tips, each passing FD-75's contentHits", () => {
    expect(ORAL_HEALTH_TIPS).toHaveLength(52);
    expect(new Set(ORAL_HEALTH_TIPS.map((t) => t.title)).size).toBe(52);
    expect(new Set(ORAL_HEALTH_TIPS.map((t) => t.body)).size).toBe(52);
    for (const tip of ORAL_HEALTH_TIPS) {
      expect(tip.title.trim(), tip.title).not.toBe('');
      expect(tip.body.trim(), tip.title).not.toBe('');
      // The same text the check reads on an item: title, body and the visual's description, with a name to look for.
      expect(contentHits(`${tip.title}\n${tip.body}`, { humanName: 'Sofia', patientNames: ['Marisol', 'Quintero'] }), tip.title).toEqual([]);
    }
  });

  it('each is at most 600 characters', () => {
    for (const tip of ORAL_HEALTH_TIPS) {
      expect(tip.body.length, tip.title).toBeLessThanOrEqual(600);
      expect(tip.title.length, tip.title).toBeLessThanOrEqual(120);
    }
  });
});
