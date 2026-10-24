import type { PortalSource } from '../contracts.js';
import type { PortalParser } from './types.js';

// A parser is written only from a payload captured from the real portal account and saved under
// server/fixtures/<source>/*.json (spec §7). No sample exists yet, so both return null and
// receive() keeps the raw payload in portal_inbox instead. Do not guess field names here.
export const parsers: Record<PortalSource, PortalParser> = {
  bayut: () => null,
  propertyfinder: () => null,
};
