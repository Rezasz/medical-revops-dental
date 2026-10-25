import type { InventoryListing } from '@contracts';
import { describe, expect, it } from 'vitest';
import { bedsOf, extraCount, queryFromSearch, searchFromQuery, sortsFor, withBeds, withSegment } from './filters';
import { offplanLine, placeLine, portalName, priceLine, specLine } from './listing';

describe('inventory filters in the URL', () => {
  it('reads known filters back and ignores unknown keys and values a stale link may carry', () => {
    const q = queryFromSearch(
      new URLSearchParams('segment=offplan&community=Dubai+Marina&bedrooms_min=2&price_max=2000000&sort=price_asc' +
        '&handover_to=2030-12-31&post_handover=true&agency_id=1&segment2=x&offset=50'),
    );
    expect(q).toEqual({
      segment: 'offplan',
      community: 'Dubai Marina',
      bedrooms_min: '2',
      price_max: '2000000',
      sort: 'price_asc',
      handover_to: '2030-12-31',
      post_handover: 'true',
    });
    expect(queryFromSearch(new URLSearchParams('segment=villa&sort=cheapest&price_min=1e9&bedrooms_max=-1&handover_to=soon&post_handover=yes'))).toEqual({});
  });

  it('writes the query string back in a stable order, empty when nothing is set', () => {
    expect(searchFromQuery({})).toBe('');
    expect(searchFromQuery({ text: '  ', community: 'JVC' })).toBe('?community=JVC');
    const q = { segment: 'rent', annual_rent_max: '120000' } as const;
    expect(queryFromSearch(new URLSearchParams(searchFromQuery(q)))).toEqual(q);
  });

  it('switching segment drops the other segments’ filters and a sort that no longer applies', () => {
    const offplan = { segment: 'offplan', developer: 'Emaar', handover_to: '2030-12-31', sort: 'handover_asc', community: 'JVC', price_max: '2000000' } as const;
    expect(withSegment(offplan, 'rent')).toEqual({ segment: 'rent', community: 'JVC' });
    const rent = { segment: 'rent', rent_frequency: 'monthly', annual_rent_min: '50000', sort: 'annual_rent_asc' } as const;
    expect(withSegment(rent, 'sale')).toEqual({ segment: 'sale' });
    expect(withSegment({ segment: 'sale', price_min: '1' }, '')).toEqual({ price_min: '1' });
    expect(sortsFor('sale')).not.toContain('handover_asc');
    expect(sortsFor('offplan')).toContain('completion_desc');
    expect(sortsFor('rent')).toContain('annual_rent_asc');
  });

  it('maps the beds choice to bedrooms_min and bedrooms_max', () => {
    expect(withBeds({}, 'studio')).toEqual({ bedrooms_min: '0', bedrooms_max: '0' });
    expect(withBeds({}, '2')).toEqual({ bedrooms_min: '2', bedrooms_max: '2' });
    expect(withBeds({ bedrooms_max: '3' }, '5+')).toEqual({ bedrooms_min: '5' });
    expect(withBeds({ bedrooms_min: '2', bedrooms_max: '2' }, '')).toEqual({});
    expect([{}, { bedrooms_min: '0', bedrooms_max: '0' }, { bedrooms_min: '3', bedrooms_max: '3' }, { bedrooms_min: '5' }].map(bedsOf)).toEqual(['', 'studio', '3', '5+']);
    // A range typed into the URL by hand has no single choice.
    expect(bedsOf({ bedrooms_min: '1', bedrooms_max: '3' })).toBe('');
  });

  it('counts the filters tucked under "More filters"', () => {
    expect(extraCount({ segment: 'offplan', community: 'JVC', text: 'x', sort: 'newest' })).toBe(0);
    expect(extraCount({ furnishing: 'furnished', developer: 'Emaar', post_handover: 'false' })).toBe(3);
  });
});

const BASE: InventoryListing = {
  id: 'a',
  reference_number: 'PL-S-NT-20260476',
  url: 'https://www.bayut.com/property/details-16658772.html',
  title: 'High Floor | Creek Tower View',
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
};

describe('listing lines', () => {
  it('prices a sale, a rent per its frequency, and a listing with no price', () => {
    expect(priceLine(BASE)).toBe('AED 2,030,000');
    expect(priceLine({ ...BASE, segment: 'rent', price: 12000, rent_frequency: 'monthly', annual_rent: 144000 })).toBe('AED 12,000 / month');
    expect(priceLine({ ...BASE, segment: 'rent', price: 130000, rent_frequency: 'yearly' })).toBe('AED 130,000 / year');
    expect(priceLine({ ...BASE, price: null })).toBe('Price on request');
  });

  it('names beds, baths and size, skipping what is missing', () => {
    expect(specLine(BASE)).toBe('1 bed · 1 bath · 735 sqft');
    expect(specLine({ ...BASE, bedrooms: 0, is_studio: true, bathrooms: 2, area_sqft: 1234.6 })).toBe('Studio · 2 baths · 1,235 sqft');
    expect(specLine({ ...BASE, bedrooms: 3, bathrooms: null, area_sqft: null })).toBe('3 beds');
  });

  it('places it from building to community without repeats', () => {
    expect(placeLine(BASE)).toBe('Creek Bay, Dubai Creek Harbour');
    expect(placeLine({ ...BASE, building: 'Burj Royale', sub_community: 'Burj Royale', community: 'Downtown Dubai' })).toBe('Burj Royale, Downtown Dubai');
    expect(placeLine({ ...BASE, building: null, sub_community: null, community: null })).toBe('');
  });

  it('sums up an off-plan listing and leaves other segments alone', () => {
    expect(offplanLine(BASE)).toBe('Emaar · Handover Apr 2030 · 10% down');
    expect(offplanLine({ ...BASE, completion_percentage: 45, post_handover_pct: 30, down_payment_pct: null })).toBe('Emaar · Handover Apr 2030 · 45% built · Pays after handover');
    expect(offplanLine({ ...BASE, segment: 'sale' })).toBe('');
  });

  it('names the portal from the link', () => {
    expect(portalName(BASE.url!)).toBe('Bayut');
    expect(portalName('https://www.propertyfinder.ae/en/plp/buy/x.html')).toBe('Property Finder');
    expect(portalName('https://example.com/x')).toBe('the portal');
  });
});
