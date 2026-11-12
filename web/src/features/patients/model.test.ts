import type { PatientLabel, PatientRecord } from '@contracts';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import {
  FILTER_CHIPS,
  addNoticeHome,
  apiErrorText,
  balanceText,
  editPatch,
  openTreatmentText,
  formFromRecord,
  LABEL_TEXT,
  labelTone,
  nextVisitText,
  queryFromSearch,
  rebaseForm,
  recallStatus,
  saveEdit,
  searchFromQuery,
  startSearchPause,
  visibleLabels,
  type PatientsQuery,
} from './model';

const TODAY = '2026-11-10';

describe('the query string', () => {
  it('the query round-trips through the URL, and an unknown filter reads as all', () => {
    const q: PatientsQuery = { q: 'ann lee', filter: 'balance_60', open: 'p-12' };
    const search = searchFromQuery(q);
    expect(search.startsWith('?')).toBe(true);
    expect(queryFromSearch(new URLSearchParams(search))).toEqual(q);

    // Empties are dropped, 'all' is the default and does not show.
    expect(searchFromQuery({ q: '', filter: 'all', open: null })).toBe('');
    expect(searchFromQuery({ q: '', filter: 'dormant', open: null })).toBe('?filter=dormant');
    expect(searchFromQuery({ q: '   ', filter: 'all', open: null })).toBe('');
    expect(queryFromSearch(new URLSearchParams(''))).toEqual({ q: '', filter: 'all', open: null });
    // A stale link or a typo cannot break the screen.
    expect(queryFromSearch(new URLSearchParams('?filter=nope&q=x'))).toEqual({ q: 'x', filter: 'all', open: null });
    // Characters that matter in a URL survive.
    const odd: PatientsQuery = { q: 'a&b=c#d', filter: 'all', open: null };
    expect(queryFromSearch(new URLSearchParams(searchFromQuery(odd)))).toEqual(odd);
    // The chips cover every filter once, in the contract's order.
    expect(FILTER_CHIPS.map((c) => c.filter)).toEqual(['all', 'recall_due', 'overdue_90', 'balance_30', 'balance_60', 'balance_90', 'open_treatment', 'new', 'ahcccs_va', 'dormant']);
    expect(FILTER_CHIPS.map((c) => c.label)).toEqual([
      'All',
      'Recall due',
      '90+ days overdue',
      'Balance 31–60',
      'Balance 61–90',
      'Balance 90+',
      'Open treatment',
      'New patients',
      'AHCCCS / VA',
      'Dormant',
    ]);
  });
});

function recall(due: string, overdue_days: number, booked: string | null = null) {
  return { type: 'prophy' as const, due, overdue_days, booked };
}

describe('recall status', () => {
  it('recall status reads as the design', () => {
    const status = (labels: PatientLabel[], r: ReturnType<typeof recall> | null) => recallStatus({ labels, recall: r }, TODAY);
    // A new patient reads as new whatever the recall says.
    expect(status(['new-patient'], recall('2026-10-01', 40))).toEqual({ text: 'New patient', tone: 'accent' });
    expect(status(['new-patient'], null)).toEqual({ text: 'New patient', tone: 'accent' });
    // Booked beats overdue.
    expect(status(['recall-due'], recall('2026-10-01', 40, '2026-11-20'))).toEqual({ text: 'Booked', tone: 'success' });
    expect(status([], recall('2026-11-09', 1))).toEqual({ text: '1 day overdue', tone: 'danger' });
    expect(status(['recall-30'], recall('2026-09-07', 64))).toEqual({ text: '64 days overdue', tone: 'danger' });
    expect(status([], recall('2026-11-10', 0))).toEqual({ text: 'Due today', tone: 'accent' });
    expect(status([], recall('2026-11-20', 0))).toEqual({ text: 'Due Nov 20', tone: 'accent' });
    // 30 days ahead is still due; 31 is up to date.
    expect(status([], recall('2026-12-10', 0))).toEqual({ text: 'Due Dec 10', tone: 'accent' });
    expect(status([], recall('2026-12-11', 0))).toEqual({ text: 'Up to date', tone: 'success' });
    expect(status([], null)).toEqual({ text: '—', tone: 'muted' });
    // A due date in another year carries the year.
    expect(recallStatus({ labels: [], recall: recall('2027-01-05', 0) }, '2026-12-20')).toEqual({ text: 'Due Jan 5, 2027', tone: 'accent' });
  });

  it('the next visit reads with the type\'s label, adds the year in another year, and says None scheduled', () => {
    expect(nextVisitText({ date: '2026-11-12', start: '09:00', type: 'prophy' }, TODAY)).toBe('Nov 12 · cleaning');
    expect(nextVisitText({ date: '2026-11-12', start: '09:00', type: 'crown_prep' }, TODAY)).toBe('Nov 12 · crown prep');
    expect(nextVisitText({ date: '2027-01-04', start: '09:00', type: 'new_patient_exam' }, TODAY)).toBe('Jan 4, 2027 · new exam');
    expect(nextVisitText(null, TODAY)).toBe('None scheduled');
  });
});

describe('labels', () => {
  it('tags show the most specific recall label', () => {
    expect(visibleLabels(['recall-due', 'recall-90', 'ar-90'])).toEqual(['recall-90', 'ar-90']);
    expect(visibleLabels(['recall-due', 'recall-30', 'treatment-open'])).toEqual(['recall-30', 'treatment-open']);
    expect(visibleLabels(['recall-due', 'new-patient'])).toEqual(['recall-due', 'new-patient']);
    expect(visibleLabels(['ar-30', 'dormant'])).toEqual(['ar-30', 'dormant']);
    expect(visibleLabels([])).toEqual([]);
    const tones: [PatientLabel, string][] = [
      ['recall-due', 'accent'],
      ['recall-30', 'danger'],
      ['recall-90', 'danger'],
      ['ar-30', 'danger'],
      ['ar-60', 'danger'],
      ['ar-90', 'danger'],
      ['treatment-open', 'accent'],
      ['new-patient', 'success'],
      ['dormant', 'muted'],
    ];
    for (const [label, tone] of tones) expect(labelTone(label), label).toBe(tone);
  });

  it('exception labels read as words, in the danger tone', () => {
    const words: [PatientLabel, string][] = [
      ['eligibility-exception', 'Eligibility issue'],
      ['prior-auth-ahcccs', 'AHCCCS prior auth'],
      ['prior-auth-va', 'VA authorization'],
    ];
    for (const [label, text] of words) {
      expect(LABEL_TEXT[label], label).toBe(text);
      expect(labelTone(label), label).toBe('danger');
    }
    // They are shown as they come: no recall rule folds them away.
    expect(visibleLabels(['recall-90', 'eligibility-exception', 'prior-auth-ahcccs', 'prior-auth-va'])).toEqual([
      'recall-90',
      'eligibility-exception',
      'prior-auth-ahcccs',
      'prior-auth-va',
    ]);
  });
});

function record(over: Partial<PatientRecord['patient']> = {}): PatientRecord {
  return {
    patient: {
      id: 'p-1',
      first_name: 'Test',
      last_name: 'Person',
      date_of_birth: '1990-02-03',
      phone: '+14805550182',
      email: 'test.person@example.com',
      preferred_channel: 'sms',
      preferred_language: 'en',
      contact_prefs: { sms: true, email: true, phone: false },
      insurance: null,
      medical_alert: false,
      status: 'active',
      ...over,
    },
    practice: { next_visit: null, recall: null, labels: [], open_treatment: { count: 0, cents: 0 }, balance: null, last_contact_at: null },
    sync: { synced_at: '2026-11-10T15:00:00.000Z', fresh: true },
  };
}

describe('editing', () => {
  it('editPatch sends only what changed and null when nothing did', () => {
    const r = record();
    const form = formFromRecord(r);
    expect(editPatch(r, form)).toBeNull();

    expect(editPatch(r, { ...form, phone: '(480) 555-0199' })).toEqual({ phone: '(480) 555-0199' });
    expect(editPatch(r, { ...form, email: ' new@example.com ' })).toEqual({ email: 'new@example.com' });
    expect(editPatch(r, { ...form, preferred_channel: 'whatsapp', preferred_language: 'fa' })).toEqual({ preferred_channel: 'whatsapp', preferred_language: 'fa' });
    // Only the toggle that moved goes, and the rest of contact_prefs stays out.
    expect(editPatch(r, { ...form, contact_prefs: { ...form.contact_prefs, sms: false } })).toEqual({ contact_prefs: { sms: false } });
    expect(editPatch(r, { ...form, contact_prefs: { sms: true, email: false, phone: true } })).toEqual({ contact_prefs: { email: false, phone: true } });

    // A phone or an email can be changed, not cleared: an emptied one is not sent, so alone it is nothing.
    expect(editPatch(r, { ...form, email: '' })).toBeNull();
    expect(editPatch(r, { ...form, email: '   ' })).toBeNull();
    expect(editPatch(r, { ...form, phone: '' })).toBeNull();
    expect(editPatch(r, { ...form, email: '', preferred_language: 'es' })).toEqual({ preferred_language: 'es' });

    // A patient with no email who leaves it empty sends nothing; one who adds it sends it.
    const bare = record({ email: null, phone: null });
    expect(editPatch(bare, formFromRecord(bare))).toBeNull();
    expect(editPatch(bare, { ...formFromRecord(bare), email: 'a@example.com' })).toEqual({ email: 'a@example.com' });

    // Names and date of birth are Dentrix's: never a key, whatever the form holds.
    const everything = editPatch(r, { phone: '(480) 555-0199', email: 'x@example.com', preferred_channel: 'email', preferred_language: 'es', contact_prefs: { sms: false, email: false, phone: true } });
    expect(everything).not.toBeNull();
    for (const key of Object.keys(everything ?? {})) expect(['phone', 'email', 'preferred_channel', 'preferred_language', 'contact_prefs']).toContain(key);
    expect(everything).not.toHaveProperty('first_name');
    expect(everything).not.toHaveProperty('last_name');
    expect(everything).not.toHaveProperty('date_of_birth');
  });
});

describe('practice record', () => {
  it('open treatment and balance read as the panel shows them', () => {
    expect(openTreatmentText({ count: 2, cents: 184000 })).toBe('2 items · $1,840.00');
    expect(openTreatmentText({ count: 1, cents: 50000 })).toBe('1 item · $500.00');
    expect(openTreatmentText({ count: 0, cents: 0 })).toBe('None');
    expect(balanceText(null)).toBe('None');
    expect(balanceText({ total_cents: 0, d0_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0 })).toBe('None');
    expect(balanceText({ total_cents: 42000, d0_30: 0, d31_60: 0, d61_90: 42000, d90_plus: 0 })).toBe('$420.00 · 61–90 days');
    expect(balanceText({ total_cents: 60000, d0_30: 10000, d31_60: 20000, d61_90: 0, d90_plus: 30000 })).toBe('$600.00 · 90+ days');
    expect(balanceText({ total_cents: 12000, d0_30: 12000, d31_60: 0, d61_90: 0, d90_plus: 0 })).toBe('$120.00 · 0–30 days');
  });
});

describe('errors', () => {
  it('API errors read as plain sentences', () => {
    const code = (status: number, c: string) => apiErrorText(new ApiError(status, c));
    expect(code(409, 'conflict')).toBe("Dentrix changed this patient while you were editing. The form now shows Dentrix's copy with your changes kept. Check it and save again.");
    expect(code(503, 'pms_unavailable')).toBe("Dentrix isn't connected right now.");
    expect(code(502, 'pms_error')).toBe('Dentrix returned an error. Try again in a minute.');
    expect(code(400, 'invalid_args')).toBe("Dentrix didn't accept these details.");
    expect(code(404, 'not_found')).toBe('This patient is no longer in Dentrix.');
    expect(code(400, 'dentrix_only')).toBe('Change this in Dentrix.');
    // Anything else falls back to the api's own wording, which never carries patient details.
    expect(apiErrorText(new ApiError(400, 'invalid_request', 'The phone is not a valid number.'))).toBe('The phone is not a valid number.');
    expect(code(500, 'some_new_code')).toBe('some new code');
    expect(apiErrorText(new Error('Failed to fetch'))).toBe('Failed to fetch');
    expect(apiErrorText('weird')).toBe('Something went wrong');
  });
});

describe('editing after the record changed (fix round 1)', () => {
  it('a save after a conflict sends only what the user changed, against the fresh record', () => {
    const opened = record();
    const form = { ...formFromRecord(opened), preferred_language: 'es' as const };
    // Dentrix's phone changed under the open form.
    const fresh = record({ phone: '+16025550111' });
    const rebased = rebaseForm(form, opened, fresh);
    expect(rebased.phone).toBe('+16025550111');
    expect(editPatch(fresh, rebased)).toEqual({ preferred_language: 'es' });
  });

  it('a field the user edited keeps their value, one they did not moves to the fresh one', () => {
    const opened = record();
    const form = { ...formFromRecord(opened), email: 'mine@example.com', contact_prefs: { sms: false, email: true, phone: false } };
    const fresh = record({ phone: '+16025550111', email: 'theirs@example.com', preferred_channel: 'email', contact_prefs: { sms: true, email: false, phone: false } });
    const rebased = rebaseForm(form, opened, fresh);
    expect(rebased.email).toBe('mine@example.com');
    expect(rebased.phone).toBe('+16025550111');
    expect(rebased.preferred_channel).toBe('email');
    // sms was toggled by the user; email was not, so it follows Dentrix; phone was not touched and did not change.
    expect(rebased.contact_prefs).toEqual({ sms: false, email: false, phone: false });
    expect(editPatch(fresh, rebased)).toEqual({ email: 'mine@example.com', contact_prefs: { sms: false } });
  });

  it('a phone typed in another format is not an edit, so it follows the fresh record', () => {
    const opened = record();
    const form = { ...formFromRecord(opened), phone: '(480) 555-0182' };
    const fresh = record({ phone: '+16025550111' });
    expect(rebaseForm(form, opened, fresh).phone).toBe('+16025550111');
  });

  it('typing the same phone in another format sends nothing', () => {
    const r = record();
    const form = formFromRecord(r);
    for (const same of ['(480) 555-0182', '480-555-0182', '480 555 0182', '4805550182', '14805550182', '+1 480 555 0182', ' +14805550182 ']) {
      expect(editPatch(r, { ...form, phone: same })).toBeNull();
    }
    // A different number still goes, as typed.
    expect(editPatch(r, { ...form, phone: '(480) 555-0183' })).toEqual({ phone: '(480) 555-0183' });
    expect(editPatch(r, { ...form, phone: '+442071838750' })).toEqual({ phone: '+442071838750' });
  });

  it('any failed save refetches the record, and a good one does not', async () => {
    const make = () => ({ onSaved: vi.fn(), onStale: vi.fn() });
    for (const code of ['conflict', 'pms_error', 'pms_unavailable', 'invalid_args', 'not_found']) {
      const then = make();
      const text = await saveEdit(() => Promise.reject(new ApiError(code === 'conflict' ? 409 : 502, code)), then);
      expect(then.onStale, code).toHaveBeenCalledTimes(1);
      expect(then.onSaved, code).not.toHaveBeenCalled();
      expect(text, code).toBe(apiErrorText(new ApiError(502, code)));
    }
    // Not an ApiError at all (the network went away).
    const offline = make();
    expect(await saveEdit(() => Promise.reject(new TypeError('Failed to fetch')), offline)).toBe('Failed to fetch');
    expect(offline.onStale).toHaveBeenCalledTimes(1);

    const ok = make();
    const saved = record({ preferred_language: 'es' });
    expect(await saveEdit(() => Promise.resolve(saved), ok)).toBeNull();
    expect(ok.onSaved).toHaveBeenCalledWith(saved);
    expect(ok.onStale).not.toHaveBeenCalled();
  });
});

describe('the record sheet and the add message (fix round 1)', () => {
  it('below the split width the message goes inside the open sheet, otherwise it is a toast', () => {
    expect(addNoticeHome(false, 'p-1')).toBe('sheet');
    expect(addNoticeHome(true, 'p-1')).toBe('toast');
    // No sheet is open, so nothing covers a toast.
    expect(addNoticeHome(false, null)).toBe('toast');
    expect(addNoticeHome(true, null)).toBe('toast');
  });
});

describe('the search pause (fix round 1)', () => {
  it('a chip clicked inside the pause stands: the pause adds the text to the query as it is when it ends', () => {
    vi.useFakeTimers();
    try {
      let current: PatientsQuery = { q: '', filter: 'all', open: null };
      const go = vi.fn();
      startSearchPause('smith', () => current, go, 250);
      vi.advanceTimersByTime(100);
      current = { q: '', filter: 'balance_90', open: 'p-7' }; // a chip, then a row
      vi.advanceTimersByTime(150);
      expect(go).toHaveBeenCalledTimes(1);
      expect(go).toHaveBeenCalledWith({ q: 'smith', filter: 'balance_90', open: 'p-7' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancelling stops it', () => {
    vi.useFakeTimers();
    try {
      const go = vi.fn();
      const cancel = startSearchPause('x', () => ({ q: '', filter: 'all', open: null }), go, 250);
      cancel();
      vi.advanceTimersByTime(1000);
      expect(go).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
