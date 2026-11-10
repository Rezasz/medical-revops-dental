import type { StaffMember } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentCard } from './index';

const member: StaffMember = {
  id: 7,
  first_name: 'Rowan',
  last_name: 'Ecker',
  email: 'rowan.ecker@example.com',
  whatsapp: '+16025550177',
  categories: [],
  active: true,
  last_assigned_at: null,
  created_at: '2026-11-10T15:00:00.000Z',
  pin_void: false,
  pin_locked_until: null,
  demo: false,
  role: 'admin',
  title: null,
};

const card = (self: boolean) =>
  renderToStaticMarkup(<AgentCard agent={member} self={self} onEdit={() => {}} onChanged={async () => {}} />);

describe('the Team card', () => {
  it('offers a temporary password for another member, but not on your own card', () => {
    expect(card(false)).toContain('aria-label="Issue temporary password to Rowan"');
    // Issuing one to yourself would end your own session before you saw it; the server refuses it (409 own_password).
    expect(card(true)).not.toContain('Issue temporary password');
    expect(card(true)).toContain('aria-label="Edit Rowan Ecker"');
  });
});
