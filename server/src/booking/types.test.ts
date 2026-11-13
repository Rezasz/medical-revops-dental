import { describe, expect, it } from 'vitest';
import { AppointmentType } from '../integrations/contracts/pms.js';
import { isOnlineBookable, NEEDS_PLAN_FIRST, ONLINE_BOOKABLE } from './types.js';

describe('bookable types (D7)', () => {
  it('cleaning, new-patient exam, emergency and consult are bookable online; every other type needs a plan first', () => {
    expect([...ONLINE_BOOKABLE].sort()).toEqual(['consult', 'emergency', 'new_patient_exam', 'prophy']);
    expect([...NEEDS_PLAN_FIRST].sort()).toEqual(
      ['bridge', 'crown_prep', 'crown_seat', 'denture', 'extraction', 'filling', 'implant_crown', 'perio_maint', 'root_canal'].sort(),
    );
    // Together they are every appointment type, each once.
    expect([...ONLINE_BOOKABLE, ...NEEDS_PLAN_FIRST].sort()).toEqual([...AppointmentType.options].sort());
    for (const t of AppointmentType.options) expect(isOnlineBookable(t), t).toBe((ONLINE_BOOKABLE as readonly string[]).includes(t));
    for (const t of ['', 'PROPHY', 'toString', '__proto__', 'prophy ']) expect(isOnlineBookable(t), t).toBe(false);
  });
});
