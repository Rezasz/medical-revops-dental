// @vitest-environment jsdom
// The four install states, from a stubbed matchMedia, navigator.standalone, the user agent and a held
// beforeinstallprompt. The module registers its listener when it loads, so each case loads a fresh copy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Install = typeof import('./install');

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

function stubDevice(d: { standaloneMedia?: boolean; navStandalone?: boolean; ua?: string }): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(display-mode: standalone)' ? (d.standaloneMedia ?? false) : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(d.ua ?? DESKTOP);
  Object.defineProperty(navigator, 'standalone', { value: d.navStandalone, configurable: true });
}

/** The browser's event: preventDefault is called by the module, and prompt() resolves userChoice. */
function promptEvent(outcome: 'accepted' | 'dismissed'): Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> } {
  const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
  e.prompt = vi.fn(async () => {});
  e.userChoice = Promise.resolve({ outcome });
  return e;
}

let install: Install;
async function load(): Promise<Install> {
  vi.resetModules();
  install = await import('./install');
  return install;
}

beforeEach(() => {
  stubDevice({});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'standalone');
});

describe('installState', () => {
  it('standalone display mode, or navigator.standalone, is installed', async () => {
    stubDevice({ standaloneMedia: true });
    expect((await load()).installState()).toBe('installed');
    stubDevice({ navStandalone: true, ua: IPHONE });
    expect((await load()).installState()).toBe('installed');
  });

  it('a held beforeinstallprompt is available, and the browser is told not to show its own bar', async () => {
    const { installState } = await load();
    expect(installState()).toBe('unsupported');
    const e = promptEvent('accepted');
    window.dispatchEvent(e);
    expect(installState()).toBe('available');
    expect(e.defaultPrevented).toBe(true);
  });

  it('an iPhone in Safari is ios, an installed one is installed, and a desktop with no prompt is unsupported', async () => {
    stubDevice({ ua: IPHONE, navStandalone: false });
    expect((await load()).installState()).toBe('ios');
    stubDevice({ ua: DESKTOP });
    expect((await load()).installState()).toBe('unsupported');
  });

  it('installed wins over a held prompt', async () => {
    const { installState } = await load();
    window.dispatchEvent(promptEvent('accepted'));
    stubDevice({ standaloneMedia: true });
    expect(installState()).toBe('installed');
  });
});

describe('promptInstall', () => {
  it('with nothing held it is unavailable', async () => {
    expect(await (await load()).promptInstall()).toBe('unavailable');
  });

  it('shows the held prompt once and returns the choice', async () => {
    const { promptInstall, installState } = await load();
    const e = promptEvent('accepted');
    window.dispatchEvent(e);
    expect(await promptInstall()).toBe('accepted');
    expect(e.prompt).toHaveBeenCalledTimes(1);
    // A prompt can be used once: the next call has none, and the state falls back.
    expect(await promptInstall()).toBe('unavailable');
    expect(installState()).toBe('unsupported');
  });

  it('a dismissed prompt is reported as dismissed', async () => {
    const { promptInstall } = await load();
    window.dispatchEvent(promptEvent('dismissed'));
    expect(await promptInstall()).toBe('dismissed');
  });
});

describe('subscribeInstall', () => {
  it('tells a listener when a prompt is held or used, and stops after unsubscribe', async () => {
    const { subscribeInstall, promptInstall } = await load();
    const seen = vi.fn();
    const off = subscribeInstall(seen);
    window.dispatchEvent(promptEvent('accepted'));
    expect(seen).toHaveBeenCalledTimes(1);
    await promptInstall();
    expect(seen).toHaveBeenCalledTimes(2);
    off();
    window.dispatchEvent(promptEvent('accepted'));
    expect(seen).toHaveBeenCalledTimes(2);
  });
});
