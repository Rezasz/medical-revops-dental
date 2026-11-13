// FD-75's publisher list, empty until FD-77 adds the social networks. The file is union-merged (.gitattributes), so
// the list must keep one publisher per line, and no publisher may claim a channel that is marked published by hand.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTENT_CHANNELS } from '../contracts.js';
import { CONTENT_PUBLISHERS } from './publishers.js';

describe('content publishers', () => {
  it('the list is one publisher per line, for union merges', () => {
    const src = readFileSync(new URL('./publishers.ts', import.meta.url), 'utf8');
    // The opening and closing brackets on lines of their own; each line between holds one name and a comma.
    const list = /export const CONTENT_PUBLISHERS: readonly ContentPublisher\[\] = \[\n((?:  [A-Za-z]+,\n)*)\];\n/.exec(src);
    expect(list, 'CONTENT_PUBLISHERS written one per line').not.toBeNull();
    expect(list?.[1]?.split('\n').filter((l) => l !== '')).toHaveLength(CONTENT_PUBLISHERS.length);
  });

  it('no two publishers share a key or a channel, and website, email and ads are marked published by hand', () => {
    const keys = CONTENT_PUBLISHERS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    const channels = CONTENT_PUBLISHERS.flatMap((p) => [...p.channels]);
    expect(new Set(channels).size).toBe(channels.length);
    for (const c of channels) expect(CONTENT_CHANNELS).toContain(c);
    expect(channels.filter((c) => c === 'website' || c === 'email' || c === 'ads')).toEqual([]);
  });
});
