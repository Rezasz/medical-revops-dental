import { freeWithoutHolds } from '../booking/holds.js';
import type { ConnectorErrorCode } from '../connectors/client.js';
import type { ConnectorRegistry } from '../connectors/registry.js';
import type { SchedulingTemplate, Slot, SlotRequest } from '../contracts.js';
import type { Db } from '../db/core.js';
import { now } from '../lib/clock.js';
import { addDays, type LocalDate } from '../lib/time.js';
import { getPracticeProfile } from '../practice/profile.js';
import { getSchedulingRules } from './rules.js';
import { findSlots } from './slots.js';

// The thin half of scheduling: fetches what Dentrix knows through the `pms` connector and hands it to the pure code.
// Errors are codes (the connector's, or `no_pms` when nothing holds the role): no patient detail passes through here.

type Deps = { db: Db; connectors: ConnectorRegistry };
type Failure = { ok: false; code: 'no_pms' | ConnectorErrorCode };

export type SlotsOutcome = { ok: true; slots: Slot[] } | Failure;
export type TemplateOutcome = { ok: true; template: SchedulingTemplate } | Failure;

/** Offers for a visit type from Dentrix's free time: at most the rules' `max_offers`, best first. */
export async function findSlotsFor(deps: Deps, req: SlotRequest, signal?: AbortSignal): Promise<SlotsOutcome> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) return { ok: false, code: 'no_pms' };
  const rules = getSchedulingRules(deps.db);
  const rule = rules.types.find((r) => r.type === req.type);
  if (!rule) return { ok: true, slots: [] };

  // Only free time at least as long as the visit can hold it; the blocks' kinds are the finder's to read. Open online
  // holds are taken out (FD-69): a time someone holds is offered to nobody else.
  const [availability, providers] = await Promise.all([
    freeWithoutHolds(deps, { from: req.from, to: req.to, ...(req.provider_id === undefined ? {} : { provider_id: req.provider_id }), min_minutes: rule.minutes }, signal),
    pms.call('list_providers', {}, signal),
  ]);
  if (!availability.ok) return availability;
  if (!providers.ok) return providers;
  const slots = findSlots(availability.value.free, req, { rules, profile: getPracticeProfile(deps.db), providers: providers.value.providers, now: now() });
  return { ok: true, slots };
}

/** The seven days of Dentrix's block template from `from`: what the Schedule page shows, read only. */
export async function loadTemplate(deps: Deps, from: LocalDate, signal?: AbortSignal): Promise<TemplateOutcome> {
  const pms = deps.connectors.forRole('pms');
  if (!pms) return { ok: false, code: 'no_pms' };
  const to = addDays(from, 6);
  const [blocks, providers] = await Promise.all([pms.call('list_schedule_blocks', { from, to }, signal), pms.call('list_providers', {}, signal)]);
  if (!blocks.ok) return blocks;
  if (!providers.ok) return providers;
  return { ok: true, template: { from, to, providers: providers.value.providers, blocks: blocks.value.blocks } };
}
