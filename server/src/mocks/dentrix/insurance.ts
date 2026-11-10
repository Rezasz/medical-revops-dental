import type { Insurance } from '../../integrations/contracts/pms.js';

/** Lower case, accents removed, spacing collapsed, so " Guardían" and "guardian" compare equal. Also folds patient names. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

interface Carrier {
  /** The name the practice knows the carrier by; answered back to the caller. */
  carrier: string;
  /** Other names the same carrier goes by on a chart (`insurance.carrier` has no plan word). */
  aliases: readonly string[];
  /** The plan types the contract covers; null means every plan. */
  plans: readonly Insurance['plan_type'][] | null;
}

/** The plans Atlantic Dental takes in network (spec §6.2). */
export const IN_NETWORK: readonly Carrier[] = [
  { carrier: 'Delta Dental PPO', aliases: ['Delta Dental'], plans: ['ppo'] },
  { carrier: 'Cigna Dental PPO', aliases: ['Cigna Dental'], plans: ['ppo'] },
  { carrier: 'MetLife PPO', aliases: ['MetLife'], plans: ['ppo'] },
  { carrier: 'Guardian', aliases: [], plans: null },
  { carrier: 'AHCCCS', aliases: [], plans: null },
  { carrier: 'VA Community Care', aliases: [], plans: null },
];

export interface ParticipationAnswer {
  in_network: boolean | null;
  carrier: string | null;
  /** The plan types taken for the matched carrier; null when every plan is taken, or nothing matched. */
  plan_types: Insurance['plan_type'][] | null;
}

/**
 * The whole name must match (after folding): "Delta" alone is not Delta Dental.
 *
 * A carrier taken for some plan types only answers `in_network: null` when asked by an alias ("Delta Dental") with no
 * plan type: the caller asks which plan, or names `plan_types`. Its full name ("Delta Dental PPO") already says the plan.
 */
export function checkParticipation(carrier: string, planType?: Insurance['plan_type']): ParticipationAnswer {
  const wanted = fold(carrier);
  const hit = IN_NETWORK.find((c) => [c.carrier, ...c.aliases].some((name) => fold(name) === wanted));
  if (!hit) return { in_network: false, carrier: null, plan_types: null };
  if (hit.plans === null) return { in_network: true, carrier: hit.carrier, plan_types: null };
  const plan_types = [...hit.plans];
  if (planType !== undefined) return { in_network: hit.plans.includes(planType), carrier: hit.carrier, plan_types };
  return { in_network: fold(hit.carrier) === wanted ? true : null, carrier: hit.carrier, plan_types };
}
