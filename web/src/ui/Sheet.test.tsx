// @vitest-environment jsdom
// The sheet's history entry and its swipe. jsdom has a real History (back() fires popstate) but no matchMedia, so each
// case stubs one; performance.now() is faked so a drag's speed is a number written here.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Sheet, useSheetOpen } from './Sheet';

function stubMedia(phone: boolean, reduced = false): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767.98px)' ? phone : query === '(prefers-reduced-motion: reduce)' ? reduced : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Resolves true when a popstate arrives within `ms`, false when none does. */
function popstateWithin(ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      window.removeEventListener('popstate', onPop);
      clearTimeout(timer);
      resolve(v);
    };
    const onPop = () => done(true);
    const timer = setTimeout(() => done(false), ms);
    window.addEventListener('popstate', onPop);
  });
}

const closed: string[] = [];

/** Two sheets opened one after the other, each closed by its own onClose, as a page would. */
function Stack() {
  const [open, setOpen] = useState<string[]>([]);
  const anySheet = useSheetOpen();
  const close = (id: string) => () => {
    closed.push(id);
    setOpen((o) => o.filter((x) => x !== id));
  };
  return (
    <>
      <p data-testid="any">{String(anySheet)}</p>
      <button type="button" onClick={() => setOpen((o) => [...o, 'A'])}>
        open A
      </button>
      <button type="button" onClick={() => setOpen((o) => [...o, 'B'])}>
        open B
      </button>
      {open.map((id) => (
        <Sheet key={id} open title={`Sheet ${id}`} onClose={close(id)}>
          <p>body {id}</p>
        </Sheet>
      ))}
    </>
  );
}

describe('the sheet and the system back button', () => {
  it('back closes only the top sheet', async () => {
    stubMedia(true);
    closed.length = 0;
    const url = window.location.href;
    render(<Stack />);
    expect(screen.getByTestId('any').textContent).toBe('false');
    fireEvent.click(screen.getByText('open A'));
    const idA = (history.state as { sheet?: string } | null)?.sheet;
    expect(typeof idA).toBe('string');
    fireEvent.click(screen.getByText('open B'));
    const idB = (history.state as { sheet?: string } | null)?.sheet;
    expect(typeof idB).toBe('string');
    expect(idB).not.toBe(idA);
    // The entry has the same address, so the router does not move.
    expect(window.location.href).toBe(url);
    expect(screen.getByTestId('any').textContent).toBe('true');

    // The system back button: only B closes, and A is still there with its entry.
    let popped = popstateWithin(500);
    await act(async () => {
      history.back();
      await popped;
    });
    expect(closed).toEqual(['B']);
    expect(screen.queryByText('Sheet B')).toBeNull();
    expect(screen.queryByText('Sheet A')).not.toBeNull();
    expect((history.state as { sheet?: string } | null)?.sheet).toBe(idA);

    // Closing A with its own button pops its entry, so a later back does not land on a dead one.
    popped = popstateWithin(500);
    await act(async () => {
      fireEvent.click(document.querySelector('.sheet__close')!);
      expect(await popped).toBe(true);
    });
    expect(closed).toEqual(['B', 'A']);
    expect(screen.queryByText('Sheet A')).toBeNull();
    expect((history.state as { sheet?: string } | null)?.sheet).toBeUndefined();
    expect(window.location.href).toBe(url);
    expect(screen.getByTestId('any').textContent).toBe('false');
  });

  it('opening under StrictMode, which sets an effect up twice in development, leaves one entry and the sheet open', async () => {
    stubMedia(true);
    render(
      <StrictMode>
        <Stack />
      </StrictMode>,
    );
    closed.length = 0;
    const settled = popstateWithin(100);
    await act(async () => {
      fireEvent.click(screen.getByText('open A'));
      expect(await settled).toBe(false);
    });
    expect(screen.queryByText('Sheet A')).not.toBeNull();
    expect(typeof (history.state as { sheet?: string } | null)?.sheet).toBe('string');
    // One back closes it: a second entry from the doubled setup would have left the sheet open.
    const popped = popstateWithin(500);
    await act(async () => {
      history.back();
      await popped;
    });
    expect(closed).toEqual(['A']);
    expect(screen.queryByText('Sheet A')).toBeNull();
  });

  it('a close that followed a link keeps the entry the link made', async () => {
    stubMedia(true);
    closed.length = 0;
    render(<Stack />);
    fireEvent.click(screen.getByText('open A'));
    // What the router does for a link inside the sheet: a new entry with no sheet in its state.
    history.pushState(null, '', '/somewhere-else');
    const popped = popstateWithin(100);
    await act(async () => {
      fireEvent.click(document.querySelector('.sheet__close')!);
      expect(await popped).toBe(false);
    });
    expect(closed).toEqual(['A']);
    expect(window.location.pathname).toBe('/somewhere-else');
    history.replaceState(null, '', '/');
  });
});

describe('the sheet and a swipe down', () => {
  let now = 0;

  /** pointerdown at y0 and time t0, pointermove to y1, pointerup at y1 and t0 + ms. Returns the sheet's transform just before the release. */
  function drag(on: Element, sheet: HTMLElement, y0: number, y1: number, ms: number): string {
    now = 1000;
    fireEvent.pointerDown(on, { pointerId: 1, button: 0, clientY: y0 });
    now = 1000 + ms;
    fireEvent.pointerMove(on, { pointerId: 1, clientY: y1 });
    const during = sheet.style.transform;
    fireEvent.pointerUp(on, { pointerId: 1, clientY: y1 });
    return during;
  }

  function open(onClose: () => void) {
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const view = render(
      <Sheet open title="Swipe me" onClose={onClose}>
        <p>body</p>
      </Sheet>,
    );
    const sheet = document.querySelector<HTMLElement>('.sheet')!;
    return { sheet, grab: document.querySelector('.sheet__grab')!, head: document.querySelector('.sheet__head')!, view };
  }

  it('a swipe past 80px closes; a short one springs back', () => {
    stubMedia(true);
    const onClose = vi.fn();
    const { sheet, grab, head } = open(onClose);

    // 50px, slowly: the sheet follows the finger, then springs back and stays open.
    expect(drag(grab, sheet, 100, 150, 400)).toBe('translateY(50px)');
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet.style.transform).toMatch(/^$|^none$|^translateY\(0(px)?\)$/);

    // 85px, slowly (0.2 px/ms): past 80px.
    drag(grab, sheet, 100, 185, 425);
    expect(onClose).toHaveBeenCalledTimes(1);

    // 40px in 40ms (1 px/ms): a flick from the header closes too.
    drag(head, sheet, 100, 140, 40);
    expect(onClose).toHaveBeenCalledTimes(2);

    // 4px in 4ms is also 1 px/ms, but it is a tap's jitter: no close.
    drag(head, sheet, 100, 104, 4);
    // A drag upward never closes.
    drag(grab, sheet, 300, 100, 100);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(sheet.style.transform).toMatch(/^$|^none$|^translateY\(0(px)?\)$/);
  });

  it('from 768px a swipe does nothing, and with reduced motion the sheet does not follow the finger', () => {
    stubMedia(false);
    const wide = vi.fn();
    const first = open(wide);
    expect(drag(first.grab, first.sheet, 100, 300, 100)).toBe('');
    expect(wide).not.toHaveBeenCalled();
    first.view.unmount();

    stubMedia(true, true);
    const reduced = vi.fn();
    const second = open(reduced);
    expect(drag(second.grab, second.sheet, 100, 150, 400)).toBe('');
    // Closing still works: only the animation is off.
    drag(second.grab, second.sheet, 100, 200, 400);
    expect(reduced).toHaveBeenCalledTimes(1);
  });
});
