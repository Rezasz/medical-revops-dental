import { describe, expect, it } from 'vitest';
import { sessionView } from './session';

describe('sessionView', () => {
  it('the owner is an admin with the admin home, shown as the break-glass owner', () => {
    expect(sessionView({ user: { kind: 'owner' }, name: null, must_change: false })).toEqual({
      role: 'admin',
      home: '/leads',
      name: 'Owner',
      roleLabel: 'Owner (break-glass)',
    });
  });

  it('a staff admin gets the admin pages under their own name', () => {
    expect(sessionView({ user: { kind: 'staff', staff_id: 3, role: 'admin' }, name: 'Wren Calloway', must_change: false })).toEqual({
      role: 'admin',
      home: '/leads',
      name: 'Wren Calloway',
      roleLabel: 'Admin',
    });
  });

  it('a staff member gets their own inbox', () => {
    expect(sessionView({ user: { kind: 'staff', staff_id: 4, role: 'staff' }, name: 'Tobin Ashe', must_change: false })).toEqual({
      role: 'staff',
      home: '/my-leads',
      name: 'Tobin Ashe',
      roleLabel: 'Staff',
    });
  });
});
