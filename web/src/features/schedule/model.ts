import type { AppointmentTypeRule, SchedulingRules, SchedulingTemplate } from '@contracts';

type Block = SchedulingTemplate['blocks'][number];
type Provider = SchedulingTemplate['providers'][number];
export type BlockKind = Block['kind'];

export const BLOCK_LABELS: Record<BlockKind, string> = {
  major_production: 'Major production',
  restorative: 'Restorative',
  emergency_reserve: 'Emergency reserve',
  hygiene: 'Hygiene',
  lunch: 'Lunch',
};

/** The blocks a visit type may be given: never lunch. */
export const RULE_BLOCKS: AppointmentTypeRule['blocks'] = ['major_production', 'restorative', 'emergency_reserve', 'hygiene'];

/** The block chips offered: every allowed block but the reserve, which has no effect for a type that is not an emergency. */
export const CHIP_BLOCKS: AppointmentTypeRule['blocks'] = RULE_BLOCKS.filter((k) => k !== 'emergency_reserve');

/** The rule's blocks with one toggled. A block without a chip (the reserve) keeps the value the rule has, and the order stays that of RULE_BLOCKS so a saved rule reads the same however it was clicked. */
export function toggleBlock(blocks: AppointmentTypeRule['blocks'], kind: AppointmentTypeRule['blocks'][number]): AppointmentTypeRule['blocks'] {
  const has = blocks.includes(kind);
  return RULE_BLOCKS.filter((k) => (k === kind ? !has : blocks.includes(k)));
}

/** "13:00" as the practice reads it: "1:00 pm". */
export function clockLabel(time: string): string {
  const hours = Number(time.slice(0, 2));
  return `${hours % 12 || 12}:${time.slice(3, 5)} ${hours < 12 ? 'am' : 'pm'}`;
}

export const heldLabel = (holdUntil: string): string => `Held until ${clockLabel(holdUntil)}`;

const DAY_MS = 86_400_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface WeekGrid {
  days: { date: string; label: string }[];
  /** one row per provider; `cells[i]` are that provider's blocks on `days[i]`, in time order */
  rows: { provider: Provider; cells: Block[][] }[];
}

/** The seven days of the template by provider and day. */
export function weekGrid(t: SchedulingTemplate): WeekGrid {
  const start = Date.parse(`${t.from}T00:00:00Z`);
  const days = Array.from({ length: 7 }, (_, i) => {
    const at = new Date(start + i * DAY_MS);
    return { date: at.toISOString().slice(0, 10), label: WEEKDAYS[at.getUTCDay()]! };
  });
  const rows = t.providers.map((provider) => ({
    provider,
    cells: days.map((d) => t.blocks.filter((b) => b.provider_id === provider.id && b.date === d.date).sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0))),
  }));
  return { days, rows };
}

/** A copy of the rules with one type's rule changed. */
export function editRule(rules: SchedulingRules, type: AppointmentTypeRule['type'], patch: Partial<AppointmentTypeRule>): SchedulingRules {
  return { ...rules, types: rules.types.map((r) => (r.type === type ? { ...r, ...patch } : r)) };
}

/** The longest notice the server accepts: 30 days. */
export const MAX_NOTICE_MINUTES = 43_200;

/** Why a rule cannot be saved, or null. The server checks again; this keeps Save from going out with a typo. */
export function ruleProblem(r: AppointmentTypeRule): string | null {
  if (r.label.trim() === '') return 'Give it a name.';
  if (!Number.isInteger(r.minutes) || r.minutes < 15 || r.minutes > 240 || r.minutes % 15 !== 0) return 'Minutes: 15 to 240, in steps of 15.';
  if (!Number.isInteger(r.min_notice_minutes) || r.min_notice_minutes < 0) return 'Notice cannot be negative.';
  if (r.min_notice_minutes > MAX_NOTICE_MINUTES) return 'Notice: at most 43,200 minutes (30 days).';
  if (r.blocks.length === 0) return 'Pick at least one block.';
  return null;
}

/** The rule's provider as a select value. */
export const providerKey = (p: AppointmentTypeRule['provider']): string => ('kind' in p ? `kind:${p.kind}` : `id:${p.id}`);

export function providerFromKey(key: string): AppointmentTypeRule['provider'] {
  if (key === 'kind:hygienist') return { kind: 'hygienist' };
  if (key.startsWith('id:')) return { id: key.slice(3) };
  return { kind: 'dentist' };
}
