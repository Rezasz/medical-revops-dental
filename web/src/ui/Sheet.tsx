import { X } from 'lucide-react';
import { useEffect, useId, useRef, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { BAR_QUERY } from '../lib/useMediaQuery';

// The sheets that are open, bottom one first. Only the top one takes keys and focus: every other layer, and the app
// root behind them all, is inert. (Styles: .sheet* in features/patients/patients.css, which the app always loads.)
const layers: HTMLElement[] = [];
const watchers = new Set<() => void>();

/** True while any sheet is open (the bottom bar hides under one). */
export function useSheetOpen(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      watchers.add(onChange);
      return () => watchers.delete(onChange);
    },
    () => layers.length > 0,
    () => false,
  );
}

function syncInert(): void {
  const root = document.getElementById('root');
  if (root) root.inert = layers.length > 0;
  const top = layers.at(-1);
  for (const layer of layers) layer.inert = layer !== top;
  document.body.classList.toggle('sheet-open', layers.length > 0);
  watchers.forEach((fn) => fn());
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// A swipe down on the handle or the header closes the sheet: past 80px, or faster than 0.5px/ms (a flick). A flick under
// 20px is a tap's jitter, not a swipe.
const SWIPE_PX = 80;
const SWIPE_SPEED = 0.5;
const FLICK_MIN_PX = 20;

/** The sheet id a history state names, or undefined. */
function sheetOf(state: unknown): string | undefined {
  const id = (state as { sheet?: unknown } | null)?.sheet;
  return typeof id === 'string' ? id : undefined;
}

function SheetLayer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const titleId = useId();
  const layer = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  // A ref, so a parent's fresh callback does not re-run the effect (and move focus again).
  const close = useRef(onClose);
  close.current = onClose;
  // This layer's history entry is named by its (stable) id. `live` is false only between a cleanup and the next setup,
  // which is how StrictMode's setup, cleanup, setup in development does not pop the entry it just made.
  const live = useRef(false);
  const stopDrag = useRef<(() => void) | null>(null);

  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    layers.push(el);
    syncInert();
    live.current = true;
    // One history entry with the same URL, so the system back button has something to pop and the router does not move.
    if (sheetOf(history.state) !== titleId) {
      const state: unknown = history.state;
      history.pushState({ ...(typeof state === 'object' && state ? state : {}), sheet: titleId }, '');
    }
    // The backdrop is a button kept out of the tab order; the first element that is in it comes first.
    [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].find((f) => f.tabIndex >= 0)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && layers.at(-1) === el) close.current();
    };
    // Back closes the top sheet only: its entry has been popped, so the state no longer names it.
    const onPop = () => {
      if (layers.at(-1) === el && sheetOf(history.state) !== titleId) close.current();
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('popstate', onPop);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('popstate', onPop);
      stopDrag.current?.();
      live.current = false;
      layers.splice(layers.indexOf(el), 1);
      syncInert();
      // A close by any other way pops the entry, but only while it is still the current one: a link that navigated away
      // from inside the sheet keeps the entry it made.
      queueMicrotask(() => {
        if (!live.current && sheetOf(history.state) === titleId) history.back();
      });
      // Back to what opened it, unless focus has already been moved somewhere on purpose.
      const now = document.activeElement;
      if (opener?.isConnected && (now === document.body || now === null || el.contains(now))) opener.focus();
    };
  }, [titleId]);

  // The swipe runs below 768px only. Move and release are read on the document, so a finger that leaves the handle
  // keeps dragging, and the close button (a button in the header) still gets its click.
  const onDown = (e: ReactPointerEvent<HTMLElement>) => {
    const el = sheet.current;
    if (!el || e.button > 0 || !window.matchMedia(BAR_QUERY).matches || (e.target as Element).closest('button')) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const y0 = e.clientY;
    const t0 = performance.now();
    let dy = 0;
    if (!reduced) el.style.transition = 'none';
    const move = (ev: PointerEvent) => {
      dy = Math.max(0, ev.clientY - y0);
      if (!reduced) el.style.transform = dy > 0 ? `translateY(${dy}px)` : '';
    };
    const end = (ev: PointerEvent) => {
      stop();
      if (ev.type === 'pointerup') dy = Math.max(0, ev.clientY - y0);
      const speed = dy / Math.max(performance.now() - t0, 1);
      if (ev.type === 'pointerup' && (dy > SWIPE_PX || (dy >= FLICK_MIN_PX && speed > SWIPE_SPEED))) {
        close.current();
        return;
      }
      if (reduced) {
        el.style.transform = '';
        return;
      }
      el.style.transition = 'transform 0.2s ease-out';
      el.style.transform = '';
    };
    const stop = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      stopDrag.current = null;
    };
    stopDrag.current?.();
    stopDrag.current = stop;
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  };

  return createPortal(
    <div className="sheet-layer" ref={layer}>
      <button type="button" className="sheet-backdrop" aria-label="Close" tabIndex={-1} onClick={() => close.current()} />
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={sheet}>
        <div className="sheet__grab" aria-hidden onPointerDown={onDown} />
        <div className="sheet__head" onPointerDown={onDown}>
          <h2 id={titleId} className="sheet__title" dir="auto">
            {title}
          </h2>
          <button type="button" className="icon-btn sheet__close" aria-label="Close" onClick={() => close.current()}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="sheet__body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * A bottom sheet below 768px and a centred dialog from it (patients.css switches at the same width). Below 768px it swipes
 * down to close; opening it adds one history entry, so the system back button closes it. Rendered into document.body; while it is open the app is
 * inert, focus moves into it, Esc and the backdrop close it, and focus goes back to what opened it.
 */
export function Sheet({ open: isOpen, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  if (!isOpen) return null;
  return (
    <SheetLayer title={title} onClose={onClose}>
      {children}
    </SheetLayer>
  );
}

