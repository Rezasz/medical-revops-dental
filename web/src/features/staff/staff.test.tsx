import type { StaffMember } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerTime } from '../../lib/clock';
import { AgentCard } from './index';

const member: StaffMember = {
  id: 7,
  first_name: 'Rowan',
  last_name: 'Ecker',
  email: 'rowan.ecker@example.com',
  whatsapp: '+16025550177',
  active: true,
  last_assigned_at: null,
  created_at: '2026-11-10T15:00:00.000Z',
  pin_void: false,
  pin_locked_until: null,
  demo: false,
  role: 'admin',
  title: null,
};

const card = (self: boolean, agent: StaffMember = member) =>
  renderToStaticMarkup(<AgentCard agent={agent} self={self} onEdit={() => {}} onChanged={async () => {}} />);

afterEach(() => {
  vi.useRealTimers();
  resetServerTime();
});

describe('the Team card', () => {
  it('offers a temporary password for another member, but not on your own card', () => {
    expect(card(false)).toContain('aria-label="Issue temporary password to Rowan"');
    // Issuing one to yourself would end your own session before you saw it; the server refuses it (409 own_password).
    expect(card(true)).not.toContain('Issue temporary password');
    expect(card(true)).toContain('aria-label="Edit Rowan Ecker"');
  });
});

describe('the PIN lock and the clocks', () => {
  it("the PIN lock is read against the browser's clock, because the server locks by the real one", () => {
    // A demo jump put the server two days ahead; a PIN lock is stamped by the real clock, so it runs by the browser's.
    const browser = Date.parse('2026-11-09T17:00:00.000Z');
    vi.useFakeTimers();
    vi.setSystemTime(browser);
    noteServerTime('2026-11-11T17:00:00.000Z', browser);
    const lockedUntil = (ms: number): StaffMember => ({ ...member, pin_locked_until: new Date(browser + ms).toISOString() });
    // An hour left on the real clock is still locked, though the server's clock is past it.
    expect(card(false, lockedUntil(3_600_000))).toContain('Locked until');
    // An hour ago on the real clock is over, though the server's clock is two days past it.
    expect(card(false, lockedUntil(-3_600_000))).not.toContain('Locked until');
  });
});
