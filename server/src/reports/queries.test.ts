import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, LeadSource, LeadStatus } from '../contracts.js';
import { createPlaybook, ensureSeedPlaybooks } from '../ai/index.js';
import { changeLeadStatus, insertMessage, type Db } from '../db/index.js';
import { seedAgent, seedLead, tmpDb, type TmpDb } from '../../test/helpers.js';
import { agentCard, agentRows, overview } from './queries.js';
import { makeRange } from './range.js';

// Real SQLite file; events are written through changeLeadStatus with the clock pinned to the
// moment each event should have happened. Times are UTC; the practice day is Phoenix, UTC−7 all year, so a day runs 07:00Z to 07:00Z.
let tmp: TmpDb;
let db: Db;

beforeEach(() => {
  tmp = tmpDb();
  db = tmp.db;
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  tmp.cleanup();
});

/** 'D HH:MM:SS' in October 2026, UTC → ISO string. */
const t = (s: string) => {
  const [d, hms] = s.split(' ') as [string, string];
  return `2026-10-${d.padStart(2, '0')}T${hms}.000Z`;
};

function lead(created: string, o: { category?: Category | null; source?: LeadSource } = {}) {
  return seedLead(db, { created_at: t(created), category: o.category ?? null, source: o.source ?? 'whatsapp' });
}
function step(leadId: number, at: string, to: LeadStatus, actor: 'system' | 'ai' | 'admin' | 'agent' = 'system', agentId?: number) {
  vi.setSystemTime(new Date(t(at)));
  changeLeadStatus(db, leadId, to, actor, agentId);
}
function say(leadId: number, at: string, author: 'lead' | 'ai') {
  insertMessage(db, { lead_id: leadId, direction: author === 'lead' ? 'in' : 'out', author, text: 'x', created_at: t(at) });
}

const R = makeRange('2026-10-10', '2026-10-16');
const NOW = new Date(t('12 07:30:10'));

/** The world every acceptance test below reads: range 10–16 Oct, previous period 3–9 Oct. */
function seedWorld() {
  const alice = seedAgent(db, { first_name: 'Alice', last_name: 'A' });
  const bob = seedAgent(db, { first_name: 'Bob', last_name: 'B' });

  // A: full journey to won. first reply 10 s, to qualified 600 s, handover→contacted 600 s.
  const A = lead('10 08:00:00', { category: 'offplan', source: 'bayut' });
  say(A.id, '10 08:01:00', 'lead');
  step(A.id, '10 08:01:00', 'chatting', 'ai');
  say(A.id, '10 08:01:10', 'ai');
  step(A.id, '10 08:11:00', 'qualified', 'ai');
  step(A.id, '10 08:11:05', 'handed_over', 'system', alice.id);
  step(A.id, '10 08:21:05', 'contacted', 'agent');
  step(A.id, '11 09:00:00', 'viewing', 'agent');
  step(A.id, '12 09:00:00', 'won', 'agent');

  // B: contacted after 1800 s, then lost. first reply 30 s, to qualified 600 s.
  const B = lead('11 10:00:00', { category: 'secondary', source: 'propertyfinder' });
  say(B.id, '11 10:00:30', 'lead');
  step(B.id, '11 10:00:30', 'chatting', 'ai');
  say(B.id, '11 10:01:00', 'ai');
  step(B.id, '11 10:10:30', 'qualified', 'ai');
  step(B.id, '11 10:10:40', 'handed_over', 'system', alice.id);
  step(B.id, '11 10:40:40', 'contacted', 'agent');
  step(B.id, '12 10:00:00', 'lost', 'agent');

  // C: handed to Bob and still waiting. first reply 100 s, to qualified 1800 s.
  const C = lead('12 06:00:00', { category: 'rental', source: 'whatsapp' });
  say(C.id, '12 06:00:00', 'lead');
  step(C.id, '12 06:00:00', 'chatting', 'ai');
  say(C.id, '12 06:01:40', 'ai');
  step(C.id, '12 06:30:00', 'qualified', 'ai');
  step(C.id, '12 06:30:10', 'handed_over', 'system', bob.id);

  // D: 23:59:59 Phoenix on the last day (counts). E: 00:00:00 Phoenix the day after (does not).
  const D = lead('17 06:59:59', { category: 'offplan' });
  lead('17 07:00:00', { category: 'offplan' });
  // G: exactly 00:00:00 Phoenix on the first day (counts); unknown category.
  const G = lead('10 07:00:00');
  // I: qualified, parked in needs_agent right now.
  const I = lead('14 05:00:00', { category: 'secondary' });
  step(I.id, '14 05:00:30', 'chatting', 'ai');
  step(I.id, '14 05:10:00', 'qualified', 'ai');
  step(I.id, '14 05:10:01', 'needs_agent', 'system');

  // Previous period. F: 23:59:59 Phoenix on 9 Oct, qualified, first reply 20 s.
  const F = lead('10 06:59:59', { category: 'offplan', source: 'bayut' });
  say(F.id, '10 07:00:00', 'lead');
  say(F.id, '10 07:00:20', 'ai');
  step(F.id, '10 07:05:00', 'qualified', 'ai');
  // K: handed to Bob before the range and never contacted (the oldest waiting lead).
  const K = lead('09 10:00:00', { category: 'offplan', source: 'bayut' });
  step(K.id, '09 10:30:00', 'qualified', 'ai');
  step(K.id, '09 11:00:00', 'handed_over', 'system', bob.id);

  return { alice, bob, A, B, C, D, G, I, F, K };
}

describe('overview', () => {
  it('counts leads per range with practice day edges, and the previous period beside it', () => {
    seedWorld();
    const o = overview(db, R, {});
    // A B C D G I in range; E (00:00 Phoenix on the 17th) is out. F and K are the previous period.
    expect(o.leads).toEqual({ value: 6, previous: 2 });
    expect(o.qualified).toEqual({ value: 4, previous: 2 });
    expect(o.qualification_rate.value).toBeCloseTo(4 / 6);
    expect(o.qualification_rate.previous).toBe(1);
    expect(o.range).toEqual({ from: '2026-10-10', to: '2026-10-16', prev_from: '2026-10-03', prev_to: '2026-10-09' });
  });

  it('counts demo leads like any other while they exist (LD-28)', () => {
    seedWorld();
    const before = overview(db, R, {});
    const d = seedLead(db, { created_at: t('12 08:00:00'), source: 'bayut', demo: true });
    step(d.id, '12 09:00:00', 'qualified');
    step(d.id, '12 09:30:00', 'needs_agent');
    say(d.id, '12 08:01:00', 'lead');
    say(d.id, '12 08:02:00', 'ai');
    const after = overview(db, R, {});
    expect(after.leads.value).toBe(before.leads.value! + 1);
    expect(after.qualified.value).toBe(before.qualified.value! + 1);
    expect(after.needs_agent_now).toBe(before.needs_agent_now + 1);
    expect(overview(db, R, { source: 'bayut' }).leads.value).toBe((before.by_source.find((s) => s.source === 'bayut')?.count ?? 0) + 1);
  });

  it('splits by source and every lead type in the admin\'s order, with unknown category counted', () => {
    ensureSeedPlaybooks(db);
    createPlaybook(db, { label: 'Commercial', when_to_use: 'Offices.' });
    seedWorld();
    const o = overview(db, R, {});
    expect(o.by_source).toEqual([
      { source: 'bayut', count: 1 },
      { source: 'propertyfinder', count: 1 },
      { source: 'whatsapp', count: 4 },
    ]);
    expect(o.by_category).toEqual([
      { category: 'offplan', count: 2 },
      { category: 'secondary', count: 2 },
      { category: 'rental', count: 1 },
      { category: 'commercial', count: 0 },
      { category: 'unknown', count: 1 },
    ]);
  });

  it('builds the funnel from lead_events: a lead counts in every stage it reached', () => {
    seedWorld();
    const funnel = Object.fromEntries(overview(db, R, {}).funnel.map((s) => [s.stage, s.count]));
    expect(funnel).toEqual({
      new: 6,
      chatting: 4,
      qualified: 4,
      handed_over: 3,
      contacted: 2,
      viewing: 1,
      won: 1,
      lost: 1,
    });
  });

  it('counts a lead once per stage even when it reached the stage twice', () => {
    const L = lead('13 08:00:00');
    step(L.id, '13 08:10:00', 'qualified', 'ai');
    step(L.id, '13 08:11:00', 'needs_agent');
    step(L.id, '13 08:12:00', 'qualified', 'admin');
    const funnel = Object.fromEntries(overview(db, R, {}).funnel.map((s) => [s.stage, s.count]));
    expect(funnel.qualified).toBe(1);
  });

  it('takes the median first-reply and to-qualified times (odd count)', () => {
    seedWorld();
    const o = overview(db, R, {});
    expect(o.median_first_reply_s).toEqual({ value: 30, previous: 20 }); // 10, 30, 100
    expect(o.median_to_qualified_s.value).toBe(600); // 600, 600, 1800
  });

  it('takes the mean of the two middles when the count is even', () => {
    seedWorld();
    const J = lead('13 08:00:00', { category: 'rental' });
    say(J.id, '13 08:00:00', 'lead');
    say(J.id, '13 08:00:50', 'ai');
    step(J.id, '13 08:20:00', 'qualified', 'ai'); // 1200 s
    const o = overview(db, R, {});
    expect(o.median_first_reply_s.value).toBe(40); // 10, 30, 50, 100
    expect(o.median_to_qualified_s.value).toBe(900); // 600, 600, 1200, 1800
  });

  it('measures the AI reply from the first lead message, ignoring agent-chat messages', () => {
    const L = lead('11 08:00:00');
    insertMessage(db, { lead_id: L.id, direction: 'in', author: 'lead', text: 'x', agent_id: seedAgent(db).id, created_at: t('11 07:59:00') });
    say(L.id, '11 08:00:10', 'ai'); // before the lead wrote: not a reply
    say(L.id, '11 08:01:00', 'lead');
    say(L.id, '11 08:01:25', 'ai');
    expect(overview(db, R, {}).median_first_reply_s.value).toBe(25);
  });

  it('buckets per_day by practice day, one row per day of the range', () => {
    seedWorld();
    const days = overview(db, R, {}).per_day;
    expect(days).toHaveLength(7);
    expect(days.map((d) => [d.date, d.leads, d.qualified])).toEqual([
      ['2026-10-10', 2, 1], // A (08:00Z) and G (00:00 Phoenix)
      ['2026-10-11', 2, 2], // B, and C at 23:00 Phoenix (06:00Z on the 12th)
      ['2026-10-12', 0, 0],
      ['2026-10-13', 1, 1], // I at 22:00 Phoenix (05:00Z on the 14th)
      ['2026-10-14', 0, 0],
      ['2026-10-15', 0, 0],
      ['2026-10-16', 1, 0], // D at 23:59:59 Phoenix
    ]);
  });

  it('counts leads in needs_agent right now, ignoring the range', () => {
    seedWorld();
    const old = lead('01 08:00:00');
    step(old.id, '01 08:10:00', 'needs_agent');
    expect(overview(db, R, {}).needs_agent_now).toBe(2);
  });

  it('filters by category and by source', () => {
    seedWorld();
    const offplan = overview(db, R, { category: 'offplan' });
    expect(offplan.leads).toEqual({ value: 2, previous: 2 }); // A, D / F, K
    expect(offplan.funnel.find((s) => s.stage === 'won')?.count).toBe(1);
    const whatsapp = overview(db, R, { source: 'whatsapp' });
    expect(whatsapp.leads.value).toBe(4); // C D G I
    expect(whatsapp.by_source.find((s) => s.source === 'bayut')?.count).toBe(0);
    expect(whatsapp.needs_agent_now).toBe(1);
    expect(overview(db, R, { category: 'rental', source: 'bayut' }).leads.value).toBe(0);
  });

  it('answers an empty range with zeros and nulls, not an error', () => {
    seedWorld();
    const empty = makeRange('2027-01-01', '2027-01-07');
    const o = overview(db, empty, {});
    expect(o.leads).toEqual({ value: 0, previous: 0 });
    expect(o.qualified).toEqual({ value: 0, previous: 0 });
    expect(o.qualification_rate).toEqual({ value: null, previous: null });
    expect(o.median_first_reply_s).toEqual({ value: null, previous: null });
    expect(o.median_to_qualified_s).toEqual({ value: null, previous: null });
    expect(o.funnel.every((s) => s.count === 0)).toBe(true);
    expect(o.per_day).toHaveLength(7);
    expect(o.per_day.every((d) => d.leads === 0 && d.qualified === 0)).toBe(true);
    expect(o.by_source.every((s) => s.count === 0)).toBe(true);
  });
});

describe('agents', () => {
  it('counts assigned, contacted, viewings, won, lost and open per agent', () => {
    const w = seedWorld();
    const rows = agentRows(db, R, {}, NOW);
    const alice = rows.find((r) => r.agent_id === w.alice.id)!;
    expect(alice).toMatchObject({
      name: 'Alice A',
      assigned: 2,
      contacted: 2,
      viewing: 1,
      won: 1,
      lost: 1,
      open: 0,
      close_rate: 0.5,
      median_handover_to_contacted_s: 1200, // 600 and 1800
      oldest_uncontacted_age_s: null,
    });
    const bob = rows.find((r) => r.agent_id === w.bob.id)!;
    // K was handed over before the range, so only C counts as assigned.
    expect(bob).toMatchObject({ assigned: 1, contacted: 0, viewing: 0, won: 0, lost: 0, open: 1, close_rate: 0, median_handover_to_contacted_s: null });
  });

  it('ages the oldest uncontacted lead from its handover, whatever the range', () => {
    const w = seedWorld();
    const bob = agentRows(db, R, {}, NOW).find((r) => r.agent_id === w.bob.id)!;
    // K (handed over 9 Oct 11:00Z) is older than C; NOW is 12 Oct 07:30:10Z.
    expect(bob.oldest_uncontacted_age_s).toBe((Date.parse(t('12 07:30:10')) - Date.parse(t('09 11:00:00'))) / 1000);
    const later = makeRange('2026-10-20', '2026-10-21');
    expect(agentRows(db, later, {}, NOW).find((r) => r.agent_id === w.bob.id)?.oldest_uncontacted_age_s).toBe(bob.oldest_uncontacted_age_s);
  });

  it('takes the mean of the two middle waits for an even number of contacted leads', () => {
    const w = seedWorld();
    for (const [created, wait] of [['13 08:00:00', 100], ['13 09:00:00', 200]] as const) {
      const L = lead(created);
      step(L.id, created.replace(/:00$/, ':01'), 'handed_over', 'system', w.alice.id);
      const handed = Date.parse(t(created.replace(/:00$/, ':01')));
      vi.setSystemTime(new Date(handed + wait * 1000));
      changeLeadStatus(db, L.id, 'contacted', 'agent');
    }
    const alice = agentRows(db, R, {}, NOW).find((r) => r.agent_id === w.alice.id)!;
    expect(alice.median_handover_to_contacted_s).toBe(400); // 100, 200, 600, 1800
  });

  it('counts a re-assigned lead only for the agent it is assigned to now', () => {
    const w = seedWorld();
    step(w.C.id, '13 08:00:00', 'handed_over', 'admin', w.alice.id); // C moves from Bob to Alice
    const rows = agentRows(db, R, {}, NOW);
    expect(rows.find((r) => r.agent_id === w.alice.id)?.assigned).toBe(3);
    expect(rows.find((r) => r.agent_id === w.bob.id)?.assigned).toBe(0);
    // Alice's own earlier contact on other leads does not leak onto C.
    expect(rows.find((r) => r.agent_id === w.alice.id)?.contacted).toBe(2);
  });

  it('does not credit the new agent with stages reached under the previous one', () => {
    const w = seedWorld();
    step(w.A.id, '13 09:00:00', 'won', 'admin', w.bob.id); // A (contacted, viewing, won under Alice) moves to Bob
    const rows = agentRows(db, R, {}, NOW);
    const alice = rows.find((r) => r.agent_id === w.alice.id)!;
    const bob = rows.find((r) => r.agent_id === w.bob.id)!;
    expect(alice).toMatchObject({ assigned: 1, contacted: 1, viewing: 0, won: 0, lost: 1 });
    expect(bob).toMatchObject({ assigned: 2, contacted: 0, viewing: 0, won: 0 });
    expect(bob.median_handover_to_contacted_s).toBeNull();
  });

  it('applies the category and source filters', () => {
    const w = seedWorld();
    const rental = agentRows(db, R, { category: 'rental' }, NOW);
    expect(rental.find((r) => r.agent_id === w.alice.id)?.assigned).toBe(0);
    expect(rental.find((r) => r.agent_id === w.bob.id)?.assigned).toBe(1);
    const bayut = agentRows(db, R, { source: 'bayut' }, NOW);
    expect(bayut.find((r) => r.agent_id === w.alice.id)?.assigned).toBe(1); // A only
  });

  it('returns zeros and nulls for an empty range, and lists active agents without leads', () => {
    seedWorld();
    seedAgent(db, { first_name: 'Cy', last_name: 'C' });
    const rows = agentRows(db, makeRange('2027-01-01', '2027-01-07'), {}, NOW);
    expect(rows).toHaveLength(3);
    for (const r of rows.filter((x) => x.name !== 'Bob B')) {
      expect(r).toMatchObject({ assigned: 0, close_rate: null, median_handover_to_contacted_s: null, oldest_uncontacted_age_s: null });
    }
  });

  it('builds one agent card with leads assigned per practice day', () => {
    const w = seedWorld();
    const card = agentCard(db, w.alice.id, R, {}, NOW)!;
    expect(card.assigned).toBe(2);
    expect(card.per_day).toHaveLength(7);
    expect(card.per_day.filter((d) => d.assigned > 0)).toEqual([
      { date: '2026-10-10', assigned: 1 },
      { date: '2026-10-11', assigned: 1 },
    ]);
    expect(agentCard(db, 9999, R, {}, NOW)).toBeNull();
  });
});
