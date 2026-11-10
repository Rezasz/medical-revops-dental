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

/** The whole name must match (after folding): "Delta" alone is not Delta Dental. */
export function checkParticipation(carrier: string, planType?: Insurance['plan_type']): { in_network: boolean; carrier: string | null } {
  const wanted = fold(carrier);
  const hit = IN_NETWORK.find((c) => [c.carrier, ...c.aliases].some((name) => fold(name) === wanted));
  if (!hit || (planType !== undefined && hit.plans !== null && !hit.plans.includes(planType))) return { in_network: false, carrier: null };
  return { in_network: true, carrier: hit.carrier };
}
