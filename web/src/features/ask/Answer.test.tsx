import type { AskAnswer } from '@contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Answer } from './Answer';

const answer: AskAnswer = {
  segments: [{ text: 'Three people are waiting, ' }, { cite: { kind: 'conversation', id: '7', label: 'Maribel Quenby', href: '/inbox/7' } }],
  cards: [{ type: 'today', figures: [{ label: 'Waiting', value: '3' }] }],
  tools: ['Read who is waiting'],
  model: 'used',
  guarded: false,
};
const html = (a: AskAnswer): string => renderToStaticMarkup(<Answer answer={a} />);

describe('an answer', () => {
  it('shows its fact cards first, then the prose with its cites as chips, then what was read', () => {
    const out = html(answer);
    const cards = out.indexOf('ask-cards');
    const prose = out.indexOf('ask-answer__text');
    const tools = out.indexOf('ask-answer__tools');
    expect(cards).toBeGreaterThanOrEqual(0);
    expect(cards).toBeLessThan(prose);
    expect(prose).toBeLessThan(tools);
    expect(out).toContain('href="/inbox/7"');
  });

  it('puts the note about missing prose after the cards too, so the facts open the answer', () => {
    const out = html({ ...answer, segments: [], model: 'failed' });
    expect(out.indexOf('ask-cards')).toBeLessThan(out.indexOf('ask-answer__note'));
  });

  it('draws each figure with its label', () => {
    const out = html(answer);
    expect(out).toContain('Waiting');
    expect(out).toContain('ask-figure__value');
  });
});
