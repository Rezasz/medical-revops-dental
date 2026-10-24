import type { Category, PortalSource } from '../contracts.js';

/** A portal lead in our own shape (spec §7), whatever the portal's payload looked like. */
export interface NormalisedPortalLead {
  source: PortalSource;
  external_id: string;
  name: string | null;
  /** E.164 */
  phone: string;
  email: string | null;
  /** The enquiry text the lead typed on the portal. */
  message: string | null;
  listing_ref: string | null;
  /** As written by formatPortalAgentRef. */
  portal_agent_ref: string | null;
  /** Filled only when the listing says sale, rent or off-plan. */
  category: Category | null;
}

/** Returns null when the payload is not a lead we can read. Never throws on odd input. */
export type PortalParser = (payload: unknown) => NormalisedPortalLead | null;
