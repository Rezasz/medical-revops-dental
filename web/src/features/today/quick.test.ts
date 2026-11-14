import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { QuickActions } from './QuickActions';
import { QUICK_ACTIONS } from './quick';

// FD-60's quick action, pinned by its key (never the list's order): the phone's way to the "Text the waitlist" chip.
describe('the text-the-waitlist quick action', () => {
  it('opens the assistant, where the chip is, after Ask the assistant', () => {
    const keys = QUICK_ACTIONS.map((a) => a.key);
    expect(QUICK_ACTIONS.find((a) => a.key === 'text_waitlist')).toEqual({ key: 'text_waitlist', label: 'Text the waitlist', sub: 'Fill an open slot', to: '/assistant', disabled: null });
    expect(keys.indexOf('text_waitlist')).toBeGreaterThan(keys.indexOf('ask_assistant'));
    expect(keys.filter((k) => k === 'text_waitlist')).toHaveLength(1);
  });
});

describe('the quick actions\' sublines', () => {
  it('every action carries a one-line sub, shown under its label', () => {
    expect(Object.fromEntries(QUICK_ACTIONS.map((a) => [a.key, a.sub]))).toEqual({
      approve_content: 'Posts waiting for your OK',
      reply_reviews: 'Answer what came in',
      ask_assistant: 'Anything about today',
      text_waitlist: 'Fill an open slot',
    });
    // The page draws each sub in its own muted element after the label, so a long one can take an ellipsis, and its words ride in a title (F86-10).
    const html = renderToStaticMarkup(createElement(QuickActions));
    for (const a of QUICK_ACTIONS) {
      expect(html, a.key).toContain(`<span class="today-quick__label">${a.label}</span><span class="today-quick__sub muted small" title="${a.sub}">${a.sub}</span>`);
    }
  });
});
