import { describe, expect, it } from 'vitest';
import { fillTemplate, placeholders } from './template.js';

describe('fillTemplate', () => {
  it('fills every placeholder', () => {
    const out = fillTemplate('New {category} lead: {lead_name} {lead_phone}\n{summary}\n{wa_link}', {
      category: 'Off-plan',
      lead_name: 'Sara',
      lead_phone: '+971501234567',
      summary: '2BR in Marina, 2M AED',
      wa_link: 'https://wa.me/971501234567',
    });
    expect(out).toBe('New Off-plan lead: Sara +971501234567\n2BR in Marina, 2M AED\nhttps://wa.me/971501234567');
  });

  it('blanks missing and unknown placeholders instead of leaking braces', () => {
    expect(fillTemplate('Hi {lead_name}, about {listing_ref}.', { lead_name: 'Omar' })).toBe('Hi Omar, about.');
    expect(fillTemplate('Hi {lead_name} {nope}!', { lead_name: null })).toBe('Hi!');
  });

  it('does not re-expand placeholders that appear inside values', () => {
    expect(fillTemplate('{lead_name}', { lead_name: '{summary}', summary: 'x' })).toBe('{summary}');
  });

  it('lists placeholders once each', () => {
    expect(placeholders('{a} {b_c} {a}')).toEqual(['a', 'b_c']);
  });
});
