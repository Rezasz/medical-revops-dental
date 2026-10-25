import type { InventoryListingDetail } from '@contracts';
import { describe, expect, it } from 'vitest';
import { factRows, linkName, mapUrl, paymentSplit, stageLabel, telUrl, whatsappUrl } from './listing';

// The fields of the captured off-plan listing (server/test/fixtures/inventory/detail_offplan.json), as the API trims them.
const OFFPLAN: InventoryListingDetail = {
  id: 'c4870a46-316e-4ac9-ab45-94e98e3852ca',
  reference_number: 'PL-S-NT-20260476',
  url: 'https://www.bayut.com/property/details-5003.html',
  title: 'High Floor | Creek Tower View | Motivated Seller',
  property_type: 'Apartment',
  segment: 'offplan',
  bedrooms: 1,
  is_studio: false,
  bathrooms: 1,
  area_sqft: 735,
  price: 2030000,
  currency: 'AED',
  rent_frequency: null,
  annual_rent: null,
  sale_type: 'resale',
  project_name: 'Creek Bay',
  developer_name: 'Emaar',
  handover_date: '2030-04-30',
  completion_percentage: null,
  down_payment_pct: 10,
  pre_handover_pct: 70,
  handover_pct: 20,
  post_handover_pct: 0,
  emirate: 'Dubai',
  community: 'Dubai Creek Harbour',
  sub_community: 'Creek Bay',
  building: null,
  furnishing: 'unfurnished',
  listed_at: '2026-09-28T08:21:16+00:00',
  description: null,
  amenities: [],
  photos: [],
  brochures: [],
  videos: [],
  installments: [],
  latitude: 25.199972,
  longitude: 55.346556,
  agent: null,
};

describe('factRows', () => {
  it('lists an off-plan listing’s facts in reading order, skipping empty ones', () => {
    expect(factRows(OFFPLAN)).toEqual([
      ['Type', 'Apartment'],
      ['Bedrooms', '1'],
      ['Bathrooms', '1'],
      ['Size', '735 sqft'],
      ['Furnishing', 'Unfurnished'],
      ['Developer', 'Emaar'],
      ['Project', 'Creek Bay'],
      ['Handover', 'Apr 2030'],
      ['Sold by', 'An owner (resale)'],
      ['Reference', 'PL-S-NT-20260476'],
      ['Listed', '28 Sep 2026'],
    ]);
  });

  it('shows a rental’s frequency and its yearly rent when it is not paid yearly', () => {
    const rent = { ...OFFPLAN, segment: 'rent' as const, is_studio: true, bedrooms: 0, rent_frequency: 'monthly', annual_rent: 96000, furnishing: 'semi_furnished' };
    const rows = new Map(factRows(rent));
    expect(rows.get('Bedrooms')).toBe('Studio');
    expect(rows.get('Rent paid')).toBe('Monthly');
    expect(rows.get('Yearly rent')).toBe('AED 96,000');
    expect(rows.get('Furnishing')).toBe('Semi furnished');
    // Off-plan facts stay off a rental.
    expect(rows.has('Developer')).toBe(false);
    expect(new Map(factRows({ ...rent, rent_frequency: 'yearly' })).has('Yearly rent')).toBe(false);
  });
});

describe('payment plan', () => {
  it('splits the price by stage, leaving out stages with nothing to pay', () => {
    expect(paymentSplit(OFFPLAN)).toBe('10% down · 70% before handover · 20% on handover');
    expect(paymentSplit({ ...OFFPLAN, post_handover_pct: 40, handover_pct: null })).toBe('10% down · 70% before handover · 40% after handover');
    expect(paymentSplit({ ...OFFPLAN, segment: 'sale' })).toBe('');
  });

  it('names the stages', () => {
    expect(stageLabel('pre_handover')).toBe('Before handover');
    expect(stageLabel('post_handover')).toBe('After handover');
    expect(stageLabel('on_booking')).toBe('On booking');
    expect(stageLabel(null)).toBe('');
  });
});

describe('links', () => {
  it('opens the map at the listing', () => {
    expect(mapUrl(OFFPLAN)).toBe('https://www.google.com/maps/search/?api=1&query=25.199972%2C55.346556');
    expect(mapUrl({ ...OFFPLAN, latitude: null })).toBeNull();
  });

  it('calls and messages the agent from the numbers as the portal gives them', () => {
    expect(telUrl('+971 52 367 5199')).toBe('tel:+971523675199');
    expect(whatsappUrl('971545695868')).toBe('https://wa.me/971545695868');
    expect(whatsappUrl('+971 54-569-5868')).toBe('https://wa.me/971545695868');
    expect(whatsappUrl('12')).toBeNull();
    expect(telUrl(null)).toBeNull();
  });

  it('names untitled brochures by their place in the list', () => {
    expect(linkName({ url: 'https://a/b.pdf', title: 'Tower brochure' }, 0, 2, 'Brochure')).toBe('Tower brochure');
    expect(linkName({ url: 'https://a/c.pdf', title: null }, 1, 2, 'Brochure')).toBe('Brochure 2');
    expect(linkName({ url: 'https://a/c.pdf', title: '  ' }, 0, 1, 'Brochure')).toBe('Brochure');
  });
});
