import { type Agent, type Category, type Lead, type LeadSource } from '../contracts.js';
import { waLink } from '../lib/phone.js';
import { parsePortalAgentRef } from '../lib/portalRef.js';

export const SOURCE_LABELS: Record<LeadSource, string> = {
  bayut: 'Bayut',
  propertyfinder: 'Property Finder',
  whatsapp: 'WhatsApp',
};

/**
 * The active agent a portal lead was addressed to: portal agent id first (bayut_agent_ref or
 * pf_agent_ref depending on the source), then email, then phone. A WhatsApp lead has no portal agent.
 */
export function matchPortalAgent(agents: Agent[], source: LeadSource, portalAgentRef: string | null): Agent | null {
  if (source === 'whatsapp') return null;
  const ref = parsePortalAgentRef(portalAgentRef);
  const active = agents.filter((a) => a.active && !a.demo);
  if (ref.id) {
    const byId = active.find((a) => (source === 'bayut' ? a.bayut_agent_ref : a.pf_agent_ref) === ref.id);
    if (byId) return byId;
  }
  if (ref.email) {
    const byEmail = active.find((a) => a.email?.toLowerCase() === ref.email);
    if (byEmail) return byEmail;
  }
  if (ref.phone) {
    const byPhone = active.find((a) => a.whatsapp === ref.phone);
    if (byPhone) return byPhone;
  }
  return null;
}

/** Oldest last_assigned_at first (never-assigned agents first), then lowest id. */
export function pickRoundRobin(agents: Agent[], category: Category): Agent | null {
  const candidates = agents.filter((a) => a.active && !a.demo && a.categories.includes(category));
  candidates.sort((a, b) => {
    if (a.last_assigned_at !== b.last_assigned_at) {
      if (a.last_assigned_at === null) return -1;
      if (b.last_assigned_at === null) return 1;
      return a.last_assigned_at < b.last_assigned_at ? -1 : 1;
    }
    return a.id - b.id;
  });
  return candidates[0] ?? null;
}

/** Values for both handover templates; app_link is the agent's view of the lead. */
export function buildTemplateValues(
  lead: Pick<Lead, 'id' | 'name' | 'phone' | 'category' | 'summary' | 'listing_ref' | 'source'>,
  agent: Pick<Agent, 'first_name'>,
  publicUrl: string,
  /** the lead type's name (LD-22: types live in the database) */
  categoryLabel: string,
): Record<string, string> {
  return {
    lead_name: lead.name ?? lead.phone,
    lead_phone: lead.phone,
    category: categoryLabel,
    summary: lead.summary ?? '',
    listing_ref: lead.listing_ref ?? '',
    source: SOURCE_LABELS[lead.source],
    wa_link: waLink(lead.phone),
    app_link: `${publicUrl.replace(/\/+$/, '')}/my-leads/${lead.id}`,
    agent_first_name: agent.first_name,
  };
}
