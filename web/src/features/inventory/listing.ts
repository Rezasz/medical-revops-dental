import type { InventoryLink, InventoryListing, InventoryListingDetail, InventorySegment } from '@contracts';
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

const words = (v: string) => {
  const t = v.replace(/_/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

function dayMonthYear(iso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ''} ${m[1]}` : null;
}

const SOLD_BY: Record<string, string> = { new: 'The developer', resale: 'An owner (resale)' };

/** The facts table of the detail page, in reading order; empty facts are left out. */
export function factRows(l: InventoryListingDetail): [string, string][] {
  const rows: [string, string | null | undefined][] = [
    ['Type', l.property_type],
    ['Bedrooms', l.is_studio || l.bedrooms === 0 ? 'Studio' : l.bedrooms !== null ? String(l.bedrooms) : null],
    ['Bathrooms', l.bathrooms !== null ? String(l.bathrooms) : null],
    ['Size', l.area_sqft !== null ? `${whole(l.area_sqft)} sqft` : null],
    ['Furnishing', l.furnishing && words(l.furnishing)],
  ];
  if (l.segment === 'rent') {
    rows.push(['Rent paid', l.rent_frequency && words(l.rent_frequency)]);
    // A monthly rent is priced per month above; the yearly figure is what landlords quote here.
    if (l.rent_frequency !== 'yearly' && l.annual_rent !== null) rows.push(['Yearly rent', `${l.currency ?? 'AED'} ${whole(l.annual_rent)}`]);
  }
  if (l.segment === 'offplan') {
    rows.push(
      ['Developer', l.developer_name],
      ['Project', l.project_name],
      ['Handover', l.handover_date && monthYear(l.handover_date)],
      ['Built', l.completion_percentage ? `${Math.round(l.completion_percentage)}%` : null],
      ['Sold by', l.sale_type && (SOLD_BY[l.sale_type] ?? words(l.sale_type))],
    );
  }
  rows.push(['Reference', l.reference_number], ['Listed', l.listed_at && dayMonthYear(l.listed_at)]);
  return rows.flatMap(([k, v]) => (v ? [[k, v] as [string, string]] : []));
}

/** "10% down · 70% before handover · 20% on handover"; empty off the off-plan segment. */
export function paymentSplit(l: InventoryListing): string {
  if (l.segment !== 'offplan') return '';
  const parts: [number | null, string][] = [
    [l.down_payment_pct, 'down'],
    [l.pre_handover_pct, 'before handover'],
    [l.handover_pct, 'on handover'],
    [l.post_handover_pct, 'after handover'],
  ];
  return parts.flatMap(([pct, label]) => (pct ? [`${Math.round(pct)}% ${label}`] : [])).join(' · ');
}

const STAGES: Record<string, string> = { pre_handover: 'Before handover', handover: 'On handover', on_handover: 'On handover', post_handover: 'After handover' };

export function stageLabel(stage: string | null): string {
  return stage ? (STAGES[stage] ?? words(stage)) : '';
}

export function mapUrl(l: InventoryListingDetail): string | null {
  if (l.latitude === null || l.longitude === null) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${l.latitude},${l.longitude}`)}`;
}

export function telUrl(n: string | null): string | null {
  const v = n?.replace(/[^\d+]/g, '') ?? '';
  return /\d{7}/.test(v) ? `tel:${v}` : null;
}

export function whatsappUrl(n: string | null): string | null {
  const digits = n?.replace(/\D/g, '') ?? '';
  return digits.length >= 7 ? `https://wa.me/${digits}` : null;
}

/** A brochure's or video's own title, else "Brochure 2" by its place (just "Brochure" when it is the only one). */
export function linkName(link: InventoryLink, index: number, count: number, word: string): string {
  return link.title?.trim() || (count > 1 ? `${word} ${index + 1}` : word);
}
