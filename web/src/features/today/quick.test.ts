import { describe, expect, it } from 'vitest';
import { QUICK_ACTIONS } from './quick';

// FD-60's quick action, pinned by its key (never the list's order): the phone's way to the "Text the waitlist" chip.
describe('the text-the-waitlist quick action', () => {
  it('opens the assistant, where the chip is, after Ask the assistant', () => {
    const keys = QUICK_ACTIONS.map((a) => a.key);
    expect(QUICK_ACTIONS.find((a) => a.key === 'text_waitlist')).toEqual({ key: 'text_waitlist', label: 'Text the waitlist', to: '/assistant', disabled: null });
    expect(keys.indexOf('text_waitlist')).toBeGreaterThan(keys.indexOf('ask_assistant'));
    expect(keys.filter((k) => k === 'text_waitlist')).toHaveLength(1);
  });
});
