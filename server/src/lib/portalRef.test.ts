import { describe, expect, it } from 'vitest';
import { formatPortalAgentRef, parsePortalAgentRef } from './portalRef.js';

describe('portal agent ref', () => {
  it('round-trips id, email and phone', () => {
    const s = formatPortalAgentRef({ id: ' 4411 ', email: 'Sara@Prima.AE', phone: '050 123 4567' });
    expect(s).toBe('id=4411;email=sara@prima.ae;phone=+971501234567');
    expect(parsePortalAgentRef(s)).toEqual({ id: '4411', email: 'sara@prima.ae', phone: '+971501234567' });
  });
  it('keeps only present parts and strips separators', () => {
    expect(formatPortalAgentRef({ id: 'a;b=c' })).toBe('id=abc');
    expect(formatPortalAgentRef({ email: '', phone: 'nope' })).toBeNull();
    expect(parsePortalAgentRef(null)).toEqual({ id: null, email: null, phone: null });
    expect(parsePortalAgentRef('garbage;email=')).toEqual({ id: null, email: null, phone: null });
  });
});
