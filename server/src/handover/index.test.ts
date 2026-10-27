import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_PAUSE_FOREVER, type Handover } from '../contracts.js';
import { getAgent, getLead, listMessages, setSetting } from '../db/index.js';
import { makeDeps, seedAgent, seedLead, seedPlaybook, type TestDeps, type TmpDb } from '../../test/helpers.js';
import { createHandover } from './index.js';

let cleanup: (() => void) | null = null;
afterEach(() => {
  vi.useRealTimers();
  cleanup?.();
});

function setup(): { deps: TestDeps; tmp: TmpDb; handover: Handover } {
  const { deps, tmp } = makeDeps();
  cleanup = tmp.cleanup;
  const handover = createHandover(deps);
  for (const c of ['offplan', 'secondary', 'rental'] as const) seedPlaybook(tmp.db, c);
  return { deps, tmp, handover };
}

function events(db: TmpDb['db'], leadId: number): { type: string; to_status: string | null; actor: string; agent_id: number | null }[] {
  return db
    .prepare('SELECT type, to_status, actor, agent_id FROM lead_events WHERE lead_id = ? ORDER BY id')
    .all(leadId) as never;
}

describe('onQualified: portal match', () => {
  it('assigns a bayut lead to the agent with the matching bayut_agent_ref, ahead of round-robin', async () => {
    const { deps, tmp, handover } = setup();
    setSetting(tmp.db, 'auto_assign_round_robin', true);
    seedAgent(tmp.db, { first_name: 'Never' });
    const sara = seedAgent(tmp.db, { first_name: 'Sara', bayut_agent_ref: 'B-77', last_assigned_at: '2026-05-01T00:00:00.000Z' });
    const lead = seedLead(tmp.db, { source: 'bayut', category: 'offplan', status: 'qualified', portal_agent_ref: 'id=B-77' });

    expect(await handover.onQualified(lead.id)).toEqual({ outcome: 'assigned', agent_id: sara.id });
    expect(getLead(tmp.db, lead.id)).toMatchObject({ status: 'handed_over', agent_id: sara.id });
    expect(deps.waSender.sent.map((s) => s.to)).toContain(sara.whatsapp);
  });

  it('matches by email, then by phone, when the id does not match', async () => {
    const { tmp, handover } = setup();
    const byEmail = seedAgent(tmp.db, { email: 'omar@prima.test' });
    const byPhone = seedAgent(tmp.db, { whatsapp: '+971501112233' });
    const l1 = seedLead(tmp.db, { source: 'propertyfinder', status: 'qualified', portal_agent_ref: 'id=zzz;email=Omar@Prima.test' });
    const l2 = seedLead(tmp.db, { source: 'propertyfinder', status: 'qualified', portal_agent_ref: 'phone=+971501112233' });

    expect(await handover.onQualified(l1.id)).toEqual({ outcome: 'assigned', agent_id: byEmail.id });
    expect(await handover.onQualified(l2.id)).toEqual({ outcome: 'assigned', agent_id: byPhone.id });
  });

  it('skips an inactive matching agent and falls through to needs_agent when round-robin is off', async () => {
    const { deps, tmp, handover } = setup();
    seedAgent(tmp.db, { bayut_agent_ref: 'B-1', active: false });
    const lead = seedLead(tmp.db, { source: 'bayut', category: 'rental', status: 'qualified', portal_agent_ref: 'id=B-1' });

    expect(await handover.onQualified(lead.id)).toEqual({ outcome: 'needs_agent' });
    expect(getLead(tmp.db, lead.id)).toMatchObject({ status: 'needs_agent', agent_id: null });
    expect(deps.waSender.sent.map((s) => s.to)).toEqual([deps.env.ADMIN_MOBILE]);
  });
});

describe('onQualified: round-robin', () => {
  it('picks the oldest last_assigned_at and rotates through the agents', async () => {
    const { tmp, handover } = setup();
    setSetting(tmp.db, 'auto_assign_round_robin', true);
    const a = seedAgent(tmp.db, { last_assigned_at: '2026-01-01T00:00:00.000Z' });
    const b = seedAgent(tmp.db, { last_assigned_at: '2026-02-01T00:00:00.000Z' });
    const fresh = seedAgent(tmp.db);
    const picks: number[] = [];
    // Distinct clock ticks: last_assigned_at has millisecond resolution and ties fall back to id.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T00:00:00.000Z') });
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 9, 1, 0, 0, i)));
      const lead = seedLead(tmp.db, { category: 'secondary', status: 'qualified' });
      const res = await handover.onQualified(lead.id);
      if (res.outcome === 'assigned') picks.push(res.agent_id);
    }
    expect(picks).toEqual([fresh.id, a.id, b.id, fresh.id]);
  });

  it('only offers agents for the lead category and never inactive ones', async () => {
    const { tmp, handover } = setup();
    setSetting(tmp.db, 'auto_assign_round_robin', true);
    seedAgent(tmp.db, { categories: ['rental'] });
    seedAgent(tmp.db, { categories: ['offplan'], active: false });
    const ok = seedAgent(tmp.db, { categories: ['offplan'], last_assigned_at: '2026-06-01T00:00:00.000Z' });
    const lead = seedLead(tmp.db, { category: 'offplan', status: 'qualified' });
    expect(await handover.onQualified(lead.id)).toEqual({ outcome: 'assigned', agent_id: ok.id });
  });

  it('with round-robin on but no candidate agent, sets needs_agent', async () => {
    const { tmp, handover } = setup();
    setSetting(tmp.db, 'auto_assign_round_robin', true);
    seedAgent(tmp.db, { categories: ['rental'] });
    const lead = seedLead(tmp.db, { category: 'offplan', status: 'qualified' });
    expect(await handover.onQualified(lead.id)).toEqual({ outcome: 'needs_agent' });
  });

  it('reads the setting on every call', async () => {
    const { tmp, handover } = setup();
    seedAgent(tmp.db);
    const l1 = seedLead(tmp.db, { category: 'offplan', status: 'qualified' });
    expect(await handover.onQualified(l1.id)).toEqual({ outcome: 'needs_agent' });
    setSetting(tmp.db, 'auto_assign_round_robin', true);
    const l2 = seedLead(tmp.db, { category: 'offplan', status: 'qualified' });
    expect((await handover.onQualified(l2.id)).outcome).toBe('assigned');
  });
});

describe('onQualified: needs_agent', () => {
  it('sets the status with a system event and alerts ADMIN_MOBILE with the lead, category and app link', async () => {
    const { deps, tmp, handover } = setup();
    const lead = seedLead(tmp.db, { name: 'Layla', category: 'offplan', status: 'qualified' });

    expect(await handover.onQualified(lead.id)).toEqual({ outcome: 'needs_agent' });

    expect(getLead(tmp.db, lead.id)!.status).toBe('needs_agent');
    expect(events(tmp.db, lead.id).at(-1)).toMatchObject({ type: 'status', to_status: 'needs_agent', actor: 'system' });
    expect(deps.waSender.sent).toHaveLength(1);
    const alert = deps.waSender.sent[0]!;
    expect(alert.to).toBe(deps.env.ADMIN_MOBILE);
    expect(alert.text).toContain('Layla');
    expect(alert.text).toContain('Off-plan');
    expect(alert.text).toContain(`https://prima.example.test/leads/${lead.id}`);
  });

  it('unknown lead is an error, not a throw', async () => {
    const { handover } = setup();
    expect(await handover.onQualified(9999)).toEqual({ outcome: 'error', error: 'lead_not_found' });
  });

  it('an unreachable agent sends the lead to needs_agent and reports the error', async () => {
    const { deps, tmp, handover } = setup();
    setSetting(tmp.db, 'auto_assign_round_robin', true);
    seedAgent(tmp.db);
    deps.waSender.linked = false;
    const lead = seedLead(tmp.db, { category: 'offplan', status: 'qualified' });
    expect(await handover.onQualified(lead.id)).toEqual({ outcome: 'error', error: 'whatsapp_not_linked' });
    expect(getLead(tmp.db, lead.id)!.status).toBe('needs_agent');
  });
});

describe('assign', () => {
  it('sends the agent template and the lead message, then records status, assignment, pause, last_assigned_at and Bitrix', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db, { first_name: 'Sara', whatsapp: '+971502222222' });
    const lead = seedLead(tmp.db, {
      name: 'Layla',
      phone: '+971551234567',
      category: 'offplan',
      status: 'needs_agent',
      summary: 'Wants a 2BR',
      listing_ref: 'MR-12',
      source: 'bayut',
    });

    expect(await handover.assign(lead.id, agent.id, 'admin')).toEqual({ ok: true });

    const [toAgent, toLead] = deps.waSender.sent;
    expect(toAgent).toMatchObject({ to: '+971502222222', lead_id: null });
    expect(toAgent!.text).toBe(
      `New Off-plan lead: Layla +971551234567\nWants a 2BR\nListing: MR-12 (Bayut)\nhttps://wa.me/971551234567\nhttps://prima.example.test/my-leads/${lead.id}`,
    );
    expect(toLead).toMatchObject({ to: '+971551234567', lead_id: lead.id, author: 'system' });
    expect(toLead!.text).toBe('Sara from Prima will contact you shortly.');
    expect(listMessages(tmp.db, lead.id).map((m) => [m.direction, m.author])).toEqual([['out', 'system']]);

    const after = getLead(tmp.db, lead.id)!;
    expect(after).toMatchObject({ status: 'handed_over', agent_id: agent.id, ai_paused_until: AI_PAUSE_FOREVER });
    expect(getAgent(tmp.db, agent.id)!.last_assigned_at).not.toBeNull();
    expect(events(tmp.db, lead.id).slice(1)).toEqual([
      { type: 'assigned', to_status: null, actor: 'admin', agent_id: agent.id },
      { type: 'status', to_status: 'handed_over', actor: 'admin', agent_id: agent.id },
      { type: 'ai_paused', to_status: null, actor: 'admin', agent_id: null },
    ]);
    expect(deps.bitrix.calls).toEqual([{ op: 'onQualified', args: [lead.id] }]);
  });

  it('uses the built-in messages when the lead has no category', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db, { first_name: 'Omar' });
    const lead = seedLead(tmp.db, { name: 'Noor', phone: '+971551111111', category: null, status: 'needs_agent' });
    expect(await handover.assign(lead.id, agent.id, 'admin')).toEqual({ ok: true });
    expect(deps.waSender.sent[0]!.text).toContain('Noor +971551111111');
    expect(deps.waSender.sent[0]!.text).not.toContain('{');
    expect(deps.waSender.sent[1]!.text).toBe('Omar from our team will contact you shortly.');
  });

  it('refuses a missing lead, a missing or inactive agent, and a closed lead without touching anything', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db);
    const off = seedAgent(tmp.db, { active: false });
    const lead = seedLead(tmp.db, { category: 'offplan', status: 'needs_agent' });
    const closed = seedLead(tmp.db, { category: 'offplan', status: 'lost' });

    expect(await handover.assign(9999, agent.id, 'admin')).toEqual({ ok: false, error: 'lead_not_found' });
    expect(await handover.assign(lead.id, 9999, 'admin')).toEqual({ ok: false, error: 'agent_not_found' });
    expect(await handover.assign(lead.id, off.id, 'admin')).toEqual({ ok: false, error: 'agent_inactive' });
    expect(await handover.assign(closed.id, agent.id, 'admin')).toEqual({ ok: false, error: 'lead_closed' });
    expect(deps.waSender.sent).toEqual([]);
    expect(getLead(tmp.db, lead.id)!.status).toBe('needs_agent');
  });

  it('never hands a real lead to a demo agent, even an active one (LD-28)', async () => {
    const { deps, tmp, handover } = setup();
    setSetting(tmp.db, 'auto_assign_round_robin', true);
    // Active and never assigned, so round robin would pick it first if it were allowed to.
    const demo = seedAgent(tmp.db, { demo: true, active: true, bayut_agent_ref: 'X9', categories: ['offplan'] });
    const lead = seedLead(tmp.db, { category: 'offplan', status: 'needs_agent' });
    expect(await handover.assign(lead.id, demo.id, 'admin')).toEqual({ ok: false, error: 'agent_demo' });
    const portal = seedLead(tmp.db, { category: 'offplan', status: 'qualified', source: 'bayut', portal_agent_ref: 'id=X9' });
    expect(await handover.onQualified(portal.id)).toEqual({ outcome: 'needs_agent' });
    // Only the admin alert went out, to the admin's number; nothing to the demo agent.
    expect(deps.waSender.sent.map((m) => m.to)).not.toContain(demo.whatsapp);
    expect(getLead(tmp.db, lead.id)).toMatchObject({ status: 'needs_agent', agent_id: null });
    expect(getLead(tmp.db, portal.id)).toMatchObject({ status: 'needs_agent', agent_id: null });
  });

  it('with the business number unlinked, fails with no state change and no Bitrix call', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db);
    const lead = seedLead(tmp.db, { category: 'offplan', status: 'needs_agent' });
    deps.waSender.linked = false;
    let attempts = 0;
    const send = deps.waSender.sendToNumber;
    deps.waSender.sendToNumber = (...args) => {
      attempts += 1;
      return send(...args);
    };

    expect(await handover.assign(lead.id, agent.id, 'admin')).toEqual({ ok: false, error: 'whatsapp_not_linked' });
    expect(attempts).toBe(0);
    expect(getLead(tmp.db, lead.id)).toMatchObject({ status: 'needs_agent', agent_id: null, ai_paused_until: null });
    expect(getAgent(tmp.db, agent.id)!.last_assigned_at).toBeNull();
    expect(deps.bitrix.calls).toEqual([]);
  });

  it('when the agent message fails, changes nothing and does not message the lead', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db);
    const lead = seedLead(tmp.db, { category: 'offplan', status: 'needs_agent' });
    deps.waSender.sendToNumber = async () => ({ ok: false, error: 'send_failed' });

    expect(await handover.assign(lead.id, agent.id, 'admin')).toEqual({ ok: false, error: 'agent_send_failed' });
    expect(getLead(tmp.db, lead.id)).toMatchObject({ status: 'needs_agent', agent_id: null });
    expect(listMessages(tmp.db, lead.id)).toEqual([]);
    expect(deps.bitrix.calls).toEqual([]);
  });

  it('when only the lead message fails as not_on_whatsapp, still hands over and flags the lead', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db);
    const lead = seedLead(tmp.db, { phone: '+971553334444', category: 'offplan', status: 'needs_agent' });
    deps.waSender.notOnWhatsApp.add(lead.phone);

    expect(await handover.assign(lead.id, agent.id, 'admin')).toEqual({ ok: true });
    const after = getLead(tmp.db, lead.id)!;
    expect(after).toMatchObject({ status: 'handed_over', agent_id: agent.id });
    expect(after.attention_reason).toMatch(/^not_on_whatsapp/);
    expect(deps.bitrix.calls).toHaveLength(1);
  });

  it('a transient lead send failure still hands over without an attention flag', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db);
    const lead = seedLead(tmp.db, { category: 'offplan', status: 'needs_agent' });
    deps.waSender.sendToLead = async () => ({ ok: false, error: 'rate_limited' });

    expect(await handover.assign(lead.id, agent.id, 'admin')).toEqual({ ok: true });
    expect(getLead(tmp.db, lead.id)).toMatchObject({ status: 'handed_over', attention_reason: null });
  });
});

describe('push notifications', () => {
  it('needs_agent notifies the admin', async () => {
    const { deps, tmp, handover } = setup();
    const lead = seedLead(tmp.db, { name: 'Layla', category: 'offplan', status: 'qualified' });
    await handover.onQualified(lead.id);
    expect(deps.notifier.sent).toEqual([
      { to: { role: 'admin' }, msg: { title: 'Lead needs an agent', body: 'Layla (Off-plan)', url: `/leads/${lead.id}`, tag: `lead-${lead.id}` } },
    ]);
  });

  it('an assignment notifies that agent only, linking to My leads', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db);
    seedAgent(tmp.db);
    const lead = seedLead(tmp.db, { name: 'Layla', category: 'rental', status: 'needs_agent' });
    expect(await handover.assign(lead.id, agent.id, 'admin')).toEqual({ ok: true });
    expect(deps.notifier.sent).toEqual([
      { to: { role: 'agent', agent_id: agent.id }, msg: { title: 'New lead for you', body: 'Layla (Rental)', url: `/my-leads/${lead.id}`, tag: `lead-${lead.id}` } },
    ]);
  });

  it('a failed assignment notifies nobody', async () => {
    const { deps, tmp, handover } = setup();
    const agent = seedAgent(tmp.db);
    deps.waSender.linked = false;
    const lead = seedLead(tmp.db, { category: 'rental', status: 'needs_agent' });
    await handover.assign(lead.id, agent.id, 'admin');
    expect(deps.notifier.sent).toEqual([]);
  });
});
