import { describe, expect, it } from 'vitest';
import { REVIEW_TOPICS, topicSummary, topicsOf } from './topics.js';

const NOW = new Date('2026-11-10T19:00:00.000Z');
const daysAgo = (n: number): string => new Date(NOW.getTime() - n * 86_400_000).toISOString();

describe('review topics', () => {
  it('topics and their 30-day deltas', () => {
    expect(REVIEW_TOPICS.map((t) => t.key)).toEqual([
      'friendly_team',
      'gentle_care',
      'wait_time',
      'cleanliness',
      'explains_clearly',
      'easy_scheduling',
      'billing_insurance',
      'kids_family',
      'modern_office',
      'emergency_help',
    ]);
    // English and Spanish, accents and case ignored, whole words.
    expect(topicsOf('The front desk staff were SO friendly, and the office was spotless.')).toEqual(['friendly_team', 'cleanliness']);
    expect(topicsOf('Muy amables y el consultorio muy limpio. Me explicaron todo.')).toEqual(['friendly_team', 'cleanliness', 'explains_clearly']);
    expect(topicsOf('I waited over an hour. Long wait.')).toEqual(['wait_time']);
    expect(topicsOf('They squeezed me in the same day for my emergency, and my kids love it here.')).toEqual(['kids_family', 'emergency_help']);
    expect(topicsOf('Nothing to say.')).toEqual([]);
    expect(topicsOf('unfriendly')).toEqual([]);

    // Last 30 days: 4 reviews; the 30 before: 2.
    const rows = [
      { posted_at: daysAgo(1), topics: ['friendly_team', 'wait_time'] },
      { posted_at: daysAgo(5), topics: ['friendly_team'] },
      { posted_at: daysAgo(12), topics: ['friendly_team', 'cleanliness'] },
      { posted_at: daysAgo(29), topics: [] },
      { posted_at: daysAgo(31), topics: ['friendly_team'] },
      { posted_at: daysAgo(59), topics: ['wait_time', 'cleanliness'] },
      // older than 60 days: in neither window
      { posted_at: daysAgo(90), topics: ['modern_office'] },
    ];
    expect(topicSummary(rows, NOW)).toEqual([
      // 3 of 4 now, 1 of 2 before: +25 points
      { key: 'friendly_team', label: 'Friendly team', share: 0.75, delta: 25 },
      // 1 of 4 now, 1 of 2 before: −25 points; ties keep the list's order
      { key: 'wait_time', label: 'Wait time', share: 0.25, delta: -25 },
      { key: 'cleanliness', label: 'Cleanliness', share: 0.25, delta: -25 },
    ]);
    // At most 6, by share.
    const many = REVIEW_TOPICS.map((t, i) => ({ posted_at: daysAgo(1), topics: REVIEW_TOPICS.slice(0, i + 1).map((x) => x.key) }));
    const top = topicSummary(many, NOW);
    expect(top.map((t) => t.key)).toEqual(REVIEW_TOPICS.slice(0, 6).map((t) => t.key));
    expect(top[0]).toMatchObject({ share: 1, delta: 100 });
    // No reviews in the last 30 days: nothing to show.
    expect(topicSummary([{ posted_at: daysAgo(40), topics: ['wait_time'] }], NOW)).toEqual([]);
  });
});
