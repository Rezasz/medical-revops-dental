import { describe, expect, it } from 'vitest';
import { adsPart } from './ads.js';
import { byEpisode, planDay, threadOf, windowDays } from './fake-context.js';
import { growthContext } from './fake-growth.js';
import type { HistoryAction } from './types.js';
import { websitePart } from './website.js';

// What the growth parts share (FD-102), over a context of invented data. The expected side is read from the plan's own actions.

type Lead = Extract<HistoryAction, { kind: 'ad_lead' }>;
type Form = Extract<HistoryAction, { kind: 'form' }>;

interface Seen {
  /** the number's invented person as one lead or form shows them */
  first: string;
  /** the last name, or its initial for a form */
  last: string;
  locale: 'en' | 'es' | null;
  what: 'lead' | 'form';
  /** the first name the form's own text carries, if it is a form's */
  texted: string | null;
}

describe('the invented people of the growth parts', () => {
  it('a number is one invented person: every lead and form on it carries the same name', () => {
    const ctx = growthContext({ free: 120 });
    const byNumber = new Map<string, Seen[]>();
    for (const day of windowDays(ctx)) {
      for (const part of [adsPart, websitePart]) {
        for (const [, list] of byEpisode(planDay(ctx, day, part))) {
          const thread = threadOf(list);
          // A booked lead rides a patient's thread: only the invented people are grouped by their number
          if (thread === null || thread.patient_id !== null || thread.channel !== 'sms') continue;
          const lead = list.find((a): a is Lead => a.kind === 'ad_lead');
          const form = list.find((a): a is Form => a.kind === 'form');
          const first = list.find((a) => a.kind === 'outbound');
          const seen: Seen | null = lead
            ? { first: lead.lead.first_name, last: lead.lead.last_name ?? '', locale: lead.lead.locale === 'es' ? 'es' : 'en', what: 'lead', texted: null }
            : form
              ? { first: form.name.split(' ')[0] as string, last: (form.name.split(' ')[1] ?? '').replace('.', ''), locale: null, what: 'form', texted: first?.kind === 'outbound' ? first.text : null }
              : null;
          if (seen !== null) byNumber.set(thread.address, [...(byNumber.get(thread.address) ?? []), seen]);
        }
      }
    }
    const shared = [...byNumber].filter(([, seen]) => seen.length >= 2);
    expect(shared.length, 'numbers that carry two or more leads or forms').toBeGreaterThanOrEqual(10);
    expect(shared.some(([, seen]) => seen.some((s) => s.what === 'lead') && seen.some((s) => s.what === 'form')), 'a number carries both a lead and a form').toBe(true);
    for (const [number, seen] of shared) {
      const [head] = seen as [Seen, ...Seen[]];
      for (const s of seen) {
        expect(s.first, `${number} first name`).toBe(head.first);
        // A form shows the last initial only: it is the last name's
        expect(s.last.slice(0, 1), `${number} last name`).toBe(head.last.slice(0, 1));
        if (s.what === 'lead' && head.what === 'lead') expect(s.last, `${number} last name`).toBe(head.last);
        if (s.what === 'lead' && head.what === 'lead') expect(s.locale, `${number} language`).toBe(head.locale);
        if (s.texted !== null) expect(s.texted, `${number} form text`).toContain(head.first);
      }
    }
  });
});
