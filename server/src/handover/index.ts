import {
  AI_PAUSE_FOREVER,
  CLOSED_STATUSES,
  type Actor,
  type AssignResult,
  type Handover,
  type HandoverResult,
} from '../contracts.js';
import {
  categoryLabel,
  changeLeadStatus,
  getAgent,
  getLead,
  getPlaybook,
  getSettings,
  listAgents,
  nowIso,
  pauseAi,
  setAttention,
  tx,
} from '../db/index.js';
import type { AppDeps } from '../deps.js';
import { fillTemplate } from '../lib/template.js';
import { buildTemplateValues, matchPortalAgent, pickRoundRobin } from './match.js';

// Used when a lead has no category or its playbook was never saved.
const FALLBACK_AGENT_MESSAGE = 'New lead: {lead_name} {lead_phone}\n{summary}\n{wa_link}\n{app_link}';
const FALLBACK_LEAD_MESSAGE = '{agent_first_name} from our team will contact you shortly.';

export function createHandover(deps: AppDeps): Handover {
  const { db } = deps;

  async function assign(leadId: number, agentId: number, actor: Actor): Promise<AssignResult> {
    const lead = getLead(db, leadId);
    if (!lead) return { ok: false, error: 'lead_not_found' };
    if ((CLOSED_STATUSES as readonly string[]).includes(lead.status)) return { ok: false, error: 'lead_closed' };
    const agent = getAgent(db, agentId);
    if (!agent) return { ok: false, error: 'agent_not_found' };
    // Checked before active: a demo agent must never receive a lead or a WhatsApp, whatever its other fields say.
    if (agent.demo) return { ok: false, error: 'agent_demo' };
    if (!agent.active) return { ok: false, error: 'agent_inactive' };
    if (deps.waSender.status().status !== 'linked') return { ok: false, error: 'whatsapp_not_linked' };

    const playbook = lead.category ? getPlaybook(db, lead.category) : null;
    const values = buildTemplateValues(lead, agent, deps.env.PUBLIC_URL, categoryLabel(db, lead.category));
    const agentText = fillTemplate(playbook?.agent_message_template.trim() || FALLBACK_AGENT_MESSAGE, values);
    const leadText = fillTemplate(playbook?.handover_message_to_lead.trim() || FALLBACK_LEAD_MESSAGE, values);

    // Agent first and all-or-nothing: if they cannot be reached nothing changes and the admin can retry.
    const toAgent = await deps.waSender.sendToNumber(agent.whatsapp, agentText);
    if (!toAgent.ok) {
      deps.log.warn({ leadId, agentId, error: toAgent.error }, 'handover: agent message not sent');
      return { ok: false, error: toAgent.error === 'not_linked' ? 'whatsapp_not_linked' : 'agent_send_failed' };
    }

    // The agent already has the lead, so a failed lead message does not undo the handover.
    const toLead = await deps.waSender.sendToLead(leadId, leadText, 'system');
    if (!toLead.ok) {
      deps.log.warn({ leadId, agentId, error: toLead.error }, 'handover: lead message not sent');
      if (toLead.error === 'not_on_whatsapp') setAttention(db, leadId, 'not_on_whatsapp: handover message not delivered');
    }

    tx(db, (t) => {
      changeLeadStatus(t, leadId, 'handed_over', actor, agentId);
      t.prepare('UPDATE agents SET last_assigned_at = ? WHERE id = ?').run(nowIso(), agentId);
      pauseAi(t, leadId, AI_PAUSE_FOREVER, actor);
    });

    void deps.notifier.notify(
      { role: 'agent', agent_id: agentId },
      {
        title: 'New lead for you',
        body: `${lead.name ?? lead.phone}${lead.category ? ` (${categoryLabel(db, lead.category)})` : ''}`,
        url: `/my-leads/${leadId}`,
        tag: `lead-${leadId}`,
      },
    );
    await deps.bitrix.onQualified(leadId);
    return { ok: true };
  }

  async function needsAgent(leadId: number): Promise<void> {
    changeLeadStatus(db, leadId, 'needs_agent', 'system');
    const lead = getLead(db, leadId);
    const category = lead?.category ? categoryLabel(db, lead.category) : 'no category';
    const text = `Lead needs an agent: ${lead?.name ?? lead?.phone ?? `#${leadId}`} (${category}). Assign: ${deps.env.PUBLIC_URL.replace(/\/+$/, '')}/leads/${leadId}`;
    void deps.notifier.notify(
      { role: 'admin' },
      { title: 'Lead needs an agent', body: `${lead?.name ?? lead?.phone ?? `#${leadId}`} (${category})`, url: `/leads/${leadId}`, tag: `lead-${leadId}` },
    );
    const sent = await deps.waSender.sendToNumber(deps.env.ADMIN_MOBILE, text);
    if (!sent.ok) deps.log.warn({ leadId, error: sent.error }, 'handover: admin alert not sent');
  }

  async function onQualified(leadId: number): Promise<HandoverResult> {
    const lead = getLead(db, leadId);
    if (!lead) return { outcome: 'error', error: 'lead_not_found' };

    const agents = listAgents(db);
    let chosen = matchPortalAgent(agents, lead.source, lead.portal_agent_ref);
    // Read per call: the admin toggles this at runtime.
    if (!chosen && getSettings(db).auto_assign_round_robin && lead.category) {
      chosen = pickRoundRobin(agents, lead.category);
    }

    if (!chosen) {
      await needsAgent(leadId);
      return { outcome: 'needs_agent' };
    }

    const res = await assign(leadId, chosen.id, 'system');
    if (res.ok) return { outcome: 'assigned', agent_id: chosen.id };
    // The lead must not sit in "qualified" unseen: surface it on the Needs-agent list.
    await needsAgent(leadId);
    return { outcome: 'error', error: res.error };
  }

  return { onQualified, assign };
}
