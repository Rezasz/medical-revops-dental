// Moves an open app onto a newly deployed version. The service worker (vite.config.ts) activates at once and claims
// open pages; this file asks for an update when the app comes back to the screen and reloads into the new version,
// but never over unsent text.

export interface FieldState {
  tag: string;
  type: string;
  value: string;
  focused: boolean;
}

const NOT_TYPING = new Set(['checkbox', 'radio', 'hidden', 'button', 'submit', 'reset', 'file', 'range', 'color', 'image']);

/** True while any text box holds unsent text or has the keyboard. */
export function hasDraft(fields: FieldState[]): boolean {
  return fields.some((f) => {
    const tag = f.tag.toLowerCase();
    const typing = tag === 'textarea' || (tag === 'input' && !NOT_TYPING.has(f.type.toLowerCase()));
    return typing && (f.focused || f.value.trim() !== '');
  });
}

function fieldsOnPage(): FieldState[] {
  return Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')).map((el) => ({
    tag: el.tagName,
    type: el instanceof HTMLInputElement ? el.type : '',
    value: el.value,
    focused: el === document.activeElement,
  }));
}

const CHECK_EVERY_MS = 60_000;

export function watchForUpdates(): void {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  // A first install also takes control; only a replacement means there is a new version to show.
  let hadController = sw.controller !== null;
  let pending = false;
  let lastCheck = 0;

  const reloadIfSafe = () => {
    if (!pending || hasDraft(fieldsOnPage())) return;
    pending = false;
    window.location.reload();
  };

  // An old page (its reload held back by a draft) that opens a lazily loaded screen asks for a chunk the new
  // deploy no longer has. Leaving the page already dropped the draft, so reload, at most once in 10 s.
  window.addEventListener('vite:preloadError', (e) => {
    let last = 0;
    try {
      last = Number(sessionStorage.getItem('ld-chunk-reload') ?? 0);
      sessionStorage.setItem('ld-chunk-reload', String(Date.now()));
    } catch {
      // Storage blocked: reload anyway; the next failure lands here again only after a full load.
    }
    if (Date.now() - last < 10_000) return;
    e.preventDefault();
    window.location.reload();
  });

  sw.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    pending = true;
    reloadIfSafe();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    // A reload that waited for a draft gets another chance each time the app comes back.
    reloadIfSafe();
    if (Date.now() - lastCheck < CHECK_EVERY_MS) return;
    lastCheck = Date.now();
    void sw
      .getRegistration()
      .then((reg) => reg?.update())
      .catch(() => {});
  });
}
