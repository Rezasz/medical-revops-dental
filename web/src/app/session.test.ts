import { describe, expect, it } from 'vitest';
import { sessionView } from './session';

describe('sessionView', () => {
  it('the owner is an admin landing on Patients, shown as the break-glass owner', () => {
    expect(sessionView({ user: { kind: 'owner' }, name: null, must_change: false })).toEqual({
      role: 'admin',
      home: '/patients',
      name: 'Owner',
      roleLabel: 'Owner (break-glass)',
    });
  });

  it('a staff admin gets the admin pages under their own name', () => {
    expect(sessionView({ user: { kind: 'staff', staff_id: 3, role: 'admin' }, name: 'Wren Calloway', must_change: false })).toEqual({
      role: 'admin',
      home: '/patients',
      name: 'Wren Calloway',
      roleLabel: 'Admin',
    });
  });

  it('a staff member gets the staff pages, landing on Patients', () => {
    expect(sessionView({ user: { kind: 'staff', staff_id: 4, role: 'staff' }, name: 'Tobin Ashe', must_change: false })).toEqual({
      role: 'staff',
      home: '/patients',
      name: 'Tobin Ashe',
      roleLabel: 'Staff',
    });
  });
});
