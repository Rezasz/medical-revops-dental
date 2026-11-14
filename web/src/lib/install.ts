// Whether this device can install the app, and the browser's install prompt, which Chrome and Edge hand over once and
// expect the page to keep. The listener is registered when this module loads (Today and Settings import it), so a prompt
// that fires before a screen mounts is not lost.

export type InstallState = 'installed' | 'available' | 'ios' | 'unsupported';

/** The non-standard event: Chrome, Edge and Samsung Internet. Safari and Firefox never fire it. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let held: InstallPromptEvent | null = null;
const watchers = new Set<() => void>();

function changed(): void {
  watchers.forEach((fn) => fn());
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Without this the browser shows its own bar, and the prompt is spent before the app's button can use it.
    e.preventDefault();
    held = e as InstallPromptEvent;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    held = null;
    changed();
  });
}

function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function isIos(): boolean {
  // iPadOS reports itself as a Mac; touch points tell them apart.
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

/** `installed`: running from the home screen. `available`: a held prompt. `ios`: Safari, where Share → Add to Home Screen is the only way. */
export function installState(): InstallState {
  if (isStandalone()) return 'installed';
  if (held) return 'available';
  if (isIos()) return 'ios';
  return 'unsupported';
}

/** Shows the held prompt, which can be used once. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const prompt = held;
  if (!prompt) return 'unavailable';
  held = null;
  changed();
  await prompt.prompt();
  return (await prompt.userChoice).outcome;
}

/** For `useSyncExternalStore`: tells the listener when a prompt arrives or is used. Returns the unsubscribe. */
export function subscribeInstall(fn: () => void): () => void {
  watchers.add(fn);
  return () => {
    watchers.delete(fn);
  };
}
