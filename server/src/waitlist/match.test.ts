import { describe, expect, it } from 'vitest';
import type { SchedulingRules } from '../contracts.js';
import type { AppointmentType, FreeInterval, Provider, WaitlistEntry } from '../integrations/contracts/pms.js';
import { DEFAULT_PRACTICE_PROFILE } from '../practice/profile.js';
import { DEFAULT_SCHEDULING_RULES } from '../scheduling/rules.js';
import type { SlotContext } from '../scheduling/slots.js';
import { rankCandidates, readExplicitReply, readReply, type FreedTime, type PatientFacts } from './match.js';

// Invented providers, patients and entries: the matcher reads ids, kinds and dates, never names.
const DENTIST = 'prov_d1';
const HYGIENIST = 'prov_h1';
const PROVIDERS: Provider[] = [
  { id: DENTIST, name: 'Dr. Vale', kind: 'dentist', title: 'DDS', color: '#000000' },
  { id: HYGIENIST, name: 'Sam Orrin', kind: 'hygienist', title: 'RDH', color: '#ffffff' },
];
// 2026-11-10T15:30Z is 08:30 on a Tuesday in Phoenix; the freed times are on Wednesday the 11th.
const NOW = new Date('2026-11-10T15:30:00Z');
const WED = '2026-11-11';

/** Wednesday's free time: the hygienist's freed hour, and the dentist's afternoon production block. */
const FREE: FreeInterval[] = [
  { provider_id: HYGIENIST, operatory_id: 'op_hyg', block_id: 'blk_h', block_kind: 'hygiene', hold_until: null, date: WED, start: '10:00', end: '11:00' },
  { provider_id: DENTIST, operatory_id: 'op_1', block_id: 'blk_d', block_kind: 'major_production', hold_until: null, date: WED, start: '13:00', end: '15:00' },
];

function ctx(rules: Partial<SchedulingRules> = {}): SlotContext {
  return { rules: { ...structuredClone(DEFAULT_SCHEDULING_RULES), ...rules }, profile: structuredClone(DEFAULT_PRACTICE_PROFILE), providers: PROVIDERS, now: NOW };
}

const HYGIENE_HOUR: FreedTime = { date: WED, start: '10:00', end: '11:00', provider_id: HYGIENIST, type: 'prophy', patient_id: 'pat_cancel' };
const PRODUCTION_HOUR: FreedTime = { date: WED, start: '13:00', end: '14:00', provider_id: DENTIST, type: 'implant_crown', patient_id: 'pat_cancel' };

let seq = 0;
function entry(id: string, over: Partial<WaitlistEntry> = {}): WaitlistEntry {
  seq += 1;
  return {
    id,
    patient_id: `pat_${id}`,
    appointment_type: 'prophy',
    provider_id: null,
    preferred_days: [],
    preferred_from: null,
    preferred_to: null,
    emergency: false,
    created_at: '2026-11-01T14:00:00.000Z',
    note: null,
    ...over,
  };
}

/** Facts for each entry's patient: a mobile of their own unless given, no insurance, English, no visits. */
function patients(entries: readonly WaitlistEntry[], over: Record<string, Partial<PatientFacts>> = {}): Map<string, PatientFacts> {
  return new Map(
    entries.map((e, i) => [
      e.patient_id,
      { mobile: `+1602555${String(1100 + i).padStart(4, '0')}`, insured: false, lang: 'en' as const, visits: [], ...over[e.patient_id] },
    ]),
  );
}

const ids = (cs: { entry: WaitlistEntry }[]): string[] => cs.map((c) => c.entry.id);
const visit = (id: string, type: AppointmentType, date: string, status = 'scheduled') => ({ id, type, date, start: '09:00', status });

describe('rankCandidates', () => {
  it('emergency first, then preferences, the same type, a required provider, insurance, then the oldest entry', () => {
    const newest = '2026-11-09T14:00:00.000Z';
    const entries = [
      // Listed worst first, so the order below is the ranking's own.
      entry('h', { appointment_type: 'perio_maint', created_at: '2026-11-05T14:00:00.000Z' }),
      entry('g', { appointment_type: 'perio_maint', created_at: '2026-11-05T14:00:00.000Z' }),
      entry('f', { appointment_type: 'perio_maint', created_at: '2026-10-01T14:00:00.000Z' }),
      entry('e', { appointment_type: 'perio_maint', created_at: newest }),
      entry('d', { appointment_type: 'perio_maint', provider_id: HYGIENIST, created_at: newest }),
      entry('c', { appointment_type: 'prophy', created_at: newest }),
      entry('b', { appointment_type: 'perio_maint', preferred_days: ['wed'], created_at: newest }),
      entry('a', { appointment_type: 'perio_maint', emergency: true, created_at: newest }),
    ];
    const ranked = rankCandidates(HYGIENE_HOUR, entries, { free: FREE, ctx: ctx(), patients: patients(entries, { pat_e: { insured: true } }) });
    expect(ids(ranked)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    // Each is offered the freed hour itself, in its room and block; only a stated preference marks it.
    expect(ranked[1]?.slot).toEqual({
      date: WED,
      start: '10:00',
      end: '11:00',
      provider_id: HYGIENIST,
      operatory_id: 'op_hyg',
      block_id: 'blk_h',
      block_kind: 'hygiene',
      matches_preference: true,
    });
    expect(ranked.map((c) => c.slot.matches_preference)).toEqual([false, true, false, false, false, false, false, false]);
    expect(ranked.every((c) => c.moves === null)).toBe(true);

    // A time window that holds the slot names it as a day does.
    const window = entry('w', { appointment_type: 'perio_maint', preferred_from: '09:00', preferred_to: '12:00', created_at: newest });
    const withWindow = [...entries, window];
    expect(ids(rankCandidates(HYGIENE_HOUR, withWindow, { free: FREE, ctx: ctx(), patients: patients(withWindow) })).slice(0, 3)).toEqual(['a', 'b', 'w']);
  });

  it('an entry is out when its provider, duration, block, preferences or an earlier visit rule it out', () => {
    const entries = [
      entry('in_any', { appointment_type: 'denture' }),
      entry('in_prefs', { appointment_type: 'denture', provider_id: DENTIST, preferred_days: ['wed', 'thu'], preferred_from: '13:00', preferred_to: '15:00' }),
      entry('in_later', { appointment_type: 'denture' }),
      entry('out_provider', { appointment_type: 'denture', provider_id: HYGIENIST }),
      entry('out_duration', { appointment_type: 'root_canal' }),
      entry('out_block', { appointment_type: 'filling' }),
      entry('out_days', { appointment_type: 'denture', preferred_days: ['mon', 'tue'] }),
      entry('out_window', { appointment_type: 'denture', preferred_from: '08:00', preferred_to: '12:00' }),
      entry('out_window_end', { appointment_type: 'denture', preferred_from: '12:00', preferred_to: '13:30' }),
      entry('out_earlier', { appointment_type: 'denture' }),
      entry('out_same_day', { appointment_type: 'denture' }),
    ];
    const facts = patients(entries, {
      pat_in_later: { visits: [visit('v_later', 'denture', '2026-11-20')] },
      pat_out_earlier: { visits: [visit('v_earlier', 'denture', '2026-11-10')] },
      pat_out_same_day: { visits: [visit('v_same', 'denture', WED)] },
    });
    const ranked = rankCandidates(PRODUCTION_HOUR, entries, { free: FREE, ctx: ctx(), patients: facts });
    expect(ids(ranked).sort()).toEqual(['in_any', 'in_later', 'in_prefs']);
    expect(ranked.every((c) => c.slot.start === '13:00' && c.slot.end === '14:00' && c.slot.block_id === 'blk_d')).toBe(true);

    // A slot of the type's length must fit inside the freed time: the same hour freed for 30 minutes holds no denture.
    const half: FreedTime = { ...PRODUCTION_HOUR, end: '13:30', type: 'crown_seat' };
    expect(rankCandidates(half, entries, { free: FREE, ctx: ctx(), patients: facts })).toEqual([]);
    // And the practice's rules for the type are the ones read: a 90-minute perio visit is out of a 60-minute hour.
    const longer = ctx({ types: DEFAULT_SCHEDULING_RULES.types.map((r) => (r.type === 'perio_maint' ? { ...r, minutes: 90 } : r)) });
    const perio = [entry('perio', { appointment_type: 'perio_maint' }), entry('prophy', { appointment_type: 'prophy' })];
    expect(ids(rankCandidates(HYGIENE_HOUR, perio, { free: FREE, ctx: longer, patients: patients(perio) }))).toEqual(['prophy']);
    // Free time Dentrix no longer reports is no slot at all.
    expect(rankCandidates(HYGIENE_HOUR, perio, { free: FREE.filter((f) => f.provider_id !== HYGIENIST), ctx: ctx(), patients: patients(perio) })).toEqual([]);
  });

  it('the patient who cancelled is never offered their own time', () => {
    const entries = [entry('own', { patient_id: 'pat_cancel', emergency: true }), entry('other')];
    const ranked = rankCandidates(HYGIENE_HOUR, entries, { free: FREE, ctx: ctx(), patients: patients(entries) });
    expect(ids(ranked)).toEqual(['other']);
    // Open time has no one who cancelled: the same entry is a candidate there.
    const open = rankCandidates({ ...HYGIENE_HOUR, patient_id: null }, entries, { free: FREE, ctx: ctx(), patients: patients(entries) });
    expect(ids(open)).toEqual(['own', 'other']);
  });

  it('one candidate per mobile number', () => {
    const entries = [
      entry('sibling', { created_at: '2026-11-02T14:00:00.000Z' }),
      entry('parent', { created_at: '2026-10-02T14:00:00.000Z' }),
      entry('no_mobile', { emergency: true }),
      entry('neighbour', { created_at: '2026-11-03T14:00:00.000Z' }),
      entry('unknown', { emergency: true }),
    ];
    const facts = patients(entries, {
      pat_sibling: { mobile: '+16025550170' },
      pat_parent: { mobile: '+16025550170' },
      pat_no_mobile: { mobile: null },
    });
    // A patient the mirror does not hold is no candidate either.
    facts.delete('pat_unknown');
    const ranked = rankCandidates(HYGIENE_HOUR, entries, { free: FREE, ctx: ctx(), patients: facts });
    expect(ids(ranked)).toEqual(['parent', 'neighbour']);
  });

  it('a later visit of that type is moved, not doubled', () => {
    const entries = [
      entry('later', { created_at: '2026-10-01T14:00:00.000Z' }),
      entry('two_later', { created_at: '2026-10-02T14:00:00.000Z' }),
      entry('earlier', { created_at: '2026-10-03T14:00:00.000Z' }),
      entry('cancelled_earlier', { created_at: '2026-10-04T14:00:00.000Z' }),
      entry('other_type', { created_at: '2026-10-05T14:00:00.000Z' }),
    ];
    const facts = patients(entries, {
      pat_later: { visits: [visit('v_later', 'prophy', '2026-11-24')] },
      pat_two_later: { visits: [visit('v_far', 'prophy', '2026-12-15'), visit('v_near', 'prophy', '2026-11-18')] },
      pat_earlier: { visits: [visit('v_earlier', 'prophy', '2026-11-10')] },
      pat_cancelled_earlier: { visits: [visit('v_gone', 'prophy', '2026-11-10', 'cancelled')] },
      pat_other_type: { visits: [visit('v_filling', 'filling', '2026-11-10')] },
    });
    const ranked = rankCandidates(HYGIENE_HOUR, entries, { free: FREE, ctx: ctx(), patients: facts });
    expect(ranked.map((c) => [c.entry.id, c.moves])).toEqual([
      ['later', 'v_later'],
      ['two_later', 'v_near'],
      ['cancelled_earlier', null],
      ['other_type', null],
    ]);
  });
});

describe('readReply', () => {
  it('readReply reads the whole message only', () => {
    for (const yes of ['YES', 'yes!', 'Sí 👍', 'si por favor', 'ok', 'Okay.', 'y', 'Yeah', 'yep', 'Yes please', 'yes, please', 'sure', 'Take it', "I'll take it", 'I’ll take it!', 'claro', 'Sí por favor', '  yes  ']) {
      expect(readReply(yes), yes).toBe('yes');
    }
    for (const no of ['no thanks', 'No', 'nope', 'No gracias', 'no, thanks.', 'NO 🙁']) expect(readReply(no), no).toBe('no');
    for (const other of ['yes but later?', 'is it with Robin?', '', '👍', 'yes no', 'not yes', 'ok what time', 'STOP', 'si, pero mañana']) {
      expect(readReply(other), other).toBeNull();
    }
  });

  it('readExplicitReply reads only the explicit yes and the explicit no, folded as readReply folds', () => {
    for (const yes of ['yes', 'YES!', 'Yes please', 'yes, please', 'Take it', "I'll take it", 'I’ll take it!', 'si', 'Sí 👍', 'si por favor', 'Sí por favor', '  yes  ']) {
      expect(readExplicitReply(yes), yes).toBe('yes');
    }
    for (const no of ['no thanks', 'No thanks.', 'no, thanks', 'No gracias', 'NO GRACIAS 🙁']) expect(readExplicitReply(no), no).toBe('no');
    // Each is a yes or a no to readReply, and neither is explicit.
    for (const bare of ['ok', 'Okay.', 'sure', 'yeah', 'yep', 'y', 'claro', 'no', 'nope', 'NO 🙁']) {
      expect(readReply(bare), bare).not.toBeNull();
      expect(readExplicitReply(bare), bare).toBeNull();
    }
    for (const other of ['yes but later?', 'is it with Robin?', '', '👍', 'yes no', 'not yes', 'si, pero mañana', 'no thanks, later']) {
      expect(readExplicitReply(other), other).toBeNull();
    }
  });
});
