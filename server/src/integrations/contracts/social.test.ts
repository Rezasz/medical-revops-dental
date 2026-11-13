import { describe, expect, it } from 'vitest';
import { CONTENT_CHANNELS } from '../../contracts.js';
import { SOCIAL_NETWORK_NAMES, SOCIAL_NETWORKS } from './social.js';

describe('the social role contract', () => {
  it("SOCIAL_NETWORKS equals CONTENT_CHANNELS' first nine", () => {
    // Two lists written in two files: the networks the connector speaks for, and the channels content may go to.
    expect([...SOCIAL_NETWORKS]).toEqual(CONTENT_CHANNELS.slice(0, 9));
    expect(Object.keys(SOCIAL_NETWORK_NAMES)).toEqual([...SOCIAL_NETWORKS]);
  });
});
