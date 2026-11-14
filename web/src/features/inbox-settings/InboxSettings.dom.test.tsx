// @vitest-environment jsdom
// A link to one of the page's sections lands on it (the section links of FD-81's fix paths). jsdom has no layout and no
// scrollIntoView, so the stub records which element the page scrolled to.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InboxSettingsPage } from './index';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let scrolled: string[] = [];

beforeEach(() => {
  scrolled = [];
  // The sections' own reads are not under test: each answers not_found, and the static sections still draw.
  vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'not_found' }, 404)));
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolled.push(this.id);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('InboxSettingsPage', () => {
  it('a section link lands on its section', () => {
    window.history.replaceState(null, '', '/settings/inbox#callback-hours');
    render(<InboxSettingsPage />);
    expect(screen.getByRole('heading', { name: 'Callback hours', level: 2 })).not.toBeNull();
    expect(scrolled).toEqual(['callback-hours']);
  });
});
