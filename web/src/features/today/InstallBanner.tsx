import { useState, useSyncExternalStore } from 'react';
import { installState, promptInstall, subscribeInstall } from '../../lib/install';
import { BAR_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Button } from '../../ui';

const KEY = 'install-banner';

/** Storage can throw (private windows, blocked site data): then the banner never shows, since "Not now" could not be kept. */
function dismissedBefore(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== null;
  } catch {
    return true;
  }
}

function remember(): void {
  try {
    window.localStorage.setItem(KEY, 'dismissed');
  } catch {
    // It stays hidden until the page is reloaded.
  }
}

/** Phone Today, once: "Add RevOps to your home screen", for a device that can install (a held prompt, or iOS Safari). */
export function InstallBanner() {
  const phone = useMediaQuery(BAR_QUERY);
  const state = useSyncExternalStore(subscribeInstall, installState, () => 'unsupported' as const);
  const [hidden, setHidden] = useState(dismissedBefore);
  if (!phone || hidden || (state !== 'available' && state !== 'ios')) return null;
  return (
    <section className="install-banner" aria-label="Install the app">
      <div className="install-banner__text">
        <strong>Add RevOps to your home screen</strong>
        {state === 'ios' && <span className="muted small">Share → Add to Home Screen</span>}
      </div>
      <div className="install-banner__actions">
        {state === 'available' && (
          <Button small onClick={() => void promptInstall().catch(() => {})}>
            Install
          </Button>
        )}
        <Button
          small
          variant="ghost"
          onClick={() => {
            remember();
            setHidden(true);
          }}
        >
          Not now
        </Button>
      </div>
    </section>
  );
}
