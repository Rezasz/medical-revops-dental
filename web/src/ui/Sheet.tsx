import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// The sheets that are open, bottom one first. Only the top one takes keys and focus: every other layer, and the app
// root behind them all, is inert. (Styles: .sheet* in features/patients/patients.css, which the app always loads.)
const layers: HTMLElement[] = [];

function syncInert(): void {
  const root = document.getElementById('root');
  if (root) root.inert = layers.length > 0;
  const top = layers.at(-1);
  for (const layer of layers) layer.inert = layer !== top;
  document.body.classList.toggle('sheet-open', layers.length > 0);
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function SheetLayer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const titleId = useId();
  const layer = useRef<HTMLDivElement>(null);
  // A ref, so a parent's fresh callback does not re-run the effect (and move focus again).
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    layers.push(el);
    syncInert();
    // The backdrop is a button kept out of the tab order; the first element that is in it comes first.
    [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].find((f) => f.tabIndex >= 0)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && layers.at(-1) === el) close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      layers.splice(layers.indexOf(el), 1);
      syncInert();
      // Back to what opened it, unless focus has already been moved somewhere on purpose.
      const now = document.activeElement;
      if (opener?.isConnected && (now === document.body || now === null || el.contains(now))) opener.focus();
    };
  }, []);

  return createPortal(
    <div className="sheet-layer" ref={layer}>
      <button type="button" className="sheet-backdrop" aria-label="Close" tabIndex={-1} onClick={() => close.current()} />
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="sheet__grab" aria-hidden />
        <div className="sheet__head">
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
 * A bottom sheet below 1100px and a centred dialog from it. Rendered into document.body; while it is open the app is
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
