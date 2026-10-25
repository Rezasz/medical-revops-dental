import type { InventoryListing, InventorySegment } from '@contracts';
import type { Tone } from '../../lib/format';

export const SEGMENT_LABELS: Record<InventorySegment, string> = { sale: 'Ready', rent: 'Rent', offplan: 'Off-plan' };
// The same colours as the matching built-in lead types: Secondary navy, Rental teal, Off-plan gold.
export const SEGMENT_TONES: Record<InventorySegment, Tone> = { sale: 'navy', rent: 'teal', offplan: 'gold' };

const PER: Record<string, string> = { yearly: 'year', monthly: 'month', weekly: 'week', daily: 'day' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const whole = (n: number) => Math.round(n).toLocaleString('en-US');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The asking price; a rent per its own frequency. */
export function priceLine(l: InventoryListing): string {
  if (l.price === null) return 'Price on request';
  const amount = `${l.currency ?? 'AED'} ${whole(l.price)}`;
  const per = l.segment === 'rent' && l.rent_frequency ? PER[l.rent_frequency] : undefined;
  return per ? `${amount} / ${per}` : amount;
}

export function specLine(l: InventoryListing): string {
  const parts: string[] = [];
  if (l.is_studio || l.bedrooms === 0) parts.push('Studio');
  else if (l.bedrooms !== null) parts.push(plural(l.bedrooms, 'bed'));
  if (l.bathrooms !== null) parts.push(plural(l.bathrooms, 'bath'));
  if (l.area_sqft !== null) parts.push(`${whole(l.area_sqft)} sqft`);
  return parts.join(' · ');
}

/** Building, sub-community, community: the portal often repeats one as the next. */
export function placeLine(l: InventoryListing): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const p of [l.building, l.sub_community, l.community]) {
    if (!p || seen.has(p.toLowerCase())) continue;
    seen.add(p.toLowerCase());
    parts.push(p);
  }
  return parts.join(', ');
}

function monthYear(day: string): string | null {
  const m = /^(\d{4})-(\d{2})/.exec(day);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? ''} ${m[1]}`.trim() : null;
}

export function offplanLine(l: InventoryListing): string {
  if (l.segment !== 'offplan') return '';
  const parts: string[] = [];
  if (l.developer_name) parts.push(l.developer_name);
  const handover = l.handover_date ? monthYear(l.handover_date) : null;
  if (handover) parts.push(`Handover ${handover}`);
  if (l.completion_percentage) parts.push(`${Math.round(l.completion_percentage)}% built`);
  if (l.down_payment_pct !== null) parts.push(`${Math.round(l.down_payment_pct)}% down`);
  if (l.post_handover_pct) parts.push('Pays after handover');
  return parts.join(' · ');
}

export function portalName(url: string): string {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return 'the portal';
  }
  if (host.endsWith('bayut.com')) return 'Bayut';
  if (host.includes('propertyfinder')) return 'Property Finder';
  return 'the portal';
}
