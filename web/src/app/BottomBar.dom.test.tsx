// @vitest-environment jsdom
// The bottom bar: five links, the longest-match active state, the inbox count, and when it hides. jsdom has no matchMedia,
// so each case stubs one that answers for the phone query and nothing else.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BottomBar, isTypingTarget } from './BottomBar';
import { ADMIN_ROUTES } from './routes';

function stubWidth(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767.98px)' ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}
const route = (pattern: string) => ADMIN_ROUTES.find((r) => r.pattern === pattern) ?? null;
function at(path: string): void {
  window.history.replaceState(null, '', path);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  at('/');
});

describe('the bottom bar', () => {
  it('is one Main nav with the same five links in order, and the page it is on is current', () => {
    stubWidth(true);
    at('/inbox');
    render(<BottomBar route={route('/inbox')} badges={{ inbox: 0 }} />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const links = [...nav.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/today', '/inbox', '/assistant', '/calls', '/more']);
    expect(links.map((a) => a.textContent)).toEqual(['Today', 'Inbox', 'Assistant', 'Calls', 'More']);
    expect(links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.getAttribute('href'))).toEqual(['/inbox']);
  });

  it('lights the longest match, so a page under Assistant that More lists does not light the raised button', () => {
    stubWidth(true);
    at('/assistant/scenarios');
    render(<BottomBar route={route('/assistant/scenarios')} badges={{ inbox: 0 }} />);
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
    cleanup();
    at('/assistant');
    render(<BottomBar route={route('/assistant')} badges={{ inbox: 0 }} />);
    expect(screen.getByRole('link', { name: 'Assistant' }).getAttribute('aria-current')).toBe('page');
  });

  it('shows the inbox count on Inbox only, and 99+ past 99', () => {
    stubWidth(true);
    at('/today');
    const { rerender } = render(<BottomBar route={route('/today')} badges={{ inbox: 7 }} />);
    expect(screen.getByRole('link', { name: /Inbox/ }).textContent).toContain('7');
    expect(screen.getByLabelText('7 waiting')).not.toBeNull();
    expect(screen.getAllByLabelText(/waiting/)).toHaveLength(1);
    rerender(<BottomBar route={route('/today')} badges={{ inbox: 140 }} />);
    expect(screen.getByLabelText('140 waiting').textContent).toBe('99+');
    rerender(<BottomBar route={route('/today')} badges={{ inbox: 0 }} />);
    expect(screen.queryByLabelText(/waiting/)).toBeNull();
  });

  it('draws nothing on a page with a back arrow, from 768px, or while a text field has focus', () => {
    stubWidth(true);
    at('/patients/3');
    render(<BottomBar route={route('/patients/:id')} badges={{ inbox: 0 }} />);
    expect(screen.queryByRole('navigation')).toBeNull();
    cleanup();

    stubWidth(false);
    at('/today');
    render(<BottomBar route={route('/today')} badges={{ inbox: 0 }} />);
    expect(screen.queryByRole('navigation')).toBeNull();
    cleanup();

    stubWidth(true);
    render(
      <>
        <input aria-label="note" />
        <input type="checkbox" aria-label="tick" />
        <BottomBar route={route('/today')} badges={{ inbox: 0 }} />
      </>,
    );
    expect(screen.getByRole('navigation', { name: 'Main' })).not.toBeNull();
    act(() => screen.getByLabelText('note').focus());
    expect(screen.queryByRole('navigation')).toBeNull();
    act(() => screen.getByLabelText('note').blur());
    expect(screen.getByRole('navigation', { name: 'Main' })).not.toBeNull();
    // A checkbox raises no keyboard, so the bar stays.
    act(() => screen.getByLabelText('tick').focus());
    expect(screen.getByRole('navigation', { name: 'Main' })).not.toBeNull();
  });

  it('isTypingTarget is true for text fields, selects and editable elements only', () => {
    const make = (html: string): Element => {
      const host = document.createElement('div');
      host.innerHTML = html;
      return host.firstElementChild as Element;
    };
    expect(isTypingTarget(make('<input>'))).toBe(true);
    expect(isTypingTarget(make('<input type="search">'))).toBe(true);
    expect(isTypingTarget(make('<textarea></textarea>'))).toBe(true);
    expect(isTypingTarget(make('<select></select>'))).toBe(true);
    expect(isTypingTarget(make('<div contenteditable="true"></div>'))).toBe(true);
    for (const type of ['checkbox', 'radio', 'range', 'button']) expect(isTypingTarget(make(`<input type="${type}">`)), type).toBe(false);
    expect(isTypingTarget(make('<button></button>'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

