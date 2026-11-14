// @vitest-environment jsdom
// The install banner on phone Today: shown for an installable device (a held prompt, or iOS), once; "Not now" is kept in
// localStorage and the banner never shows when storage throws. The install module is replaced by a controllable one:
// the real one needs a browser's beforeinstallprompt, and has its own tests.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallBanner } from './InstallBanner';

const inst = vi.hoisted(() => ({
  state: 'available' as 'installed' | 'available' | 'ios' | 'unsupported',
  watchers: new Set<() => void>(),
  prompt: vi.fn(async () => 'accepted' as const),
}));
vi.mock('../../lib/install', () => ({
  installState: () => inst.state,
  promptInstall: () => inst.prompt(),
  subscribeInstall: (fn: () => void) => {
    inst.watchers.add(fn);
    return () => inst.watchers.delete(fn);
  },
}));

function stubWidth(phone: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767.98px)' ? phone : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

beforeEach(() => {
  inst.state = 'available';
  inst.prompt.mockClear();
  stubWidth(true);
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the install banner', () => {
  it('offers Install when a prompt is held, and runs it', () => {
    render(<InstallBanner />);
    expect(screen.getByText('Add RevOps to your home screen')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Install' }));
    expect(inst.prompt).toHaveBeenCalledTimes(1);
  });

  it('on iOS it says where Share and Add to Home Screen are, with no Install button', () => {
    inst.state = 'ios';
    render(<InstallBanner />);
    expect(screen.getByText('Add RevOps to your home screen')).not.toBeNull();
    expect(screen.getByText('Share → Add to Home Screen')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
  });

  it('shows nothing when installed, when unsupported, or from 768px', () => {
    for (const state of ['installed', 'unsupported'] as const) {
      inst.state = state;
      const { container, unmount } = render(<InstallBanner />);
      expect(container.textContent, state).toBe('');
      unmount();
    }
    inst.state = 'available';
    stubWidth(false);
    const { container } = render(<InstallBanner />);
    expect(container.textContent).toBe('');
  });

  it('appears when the prompt arrives after it mounted, and goes when it is spent', () => {
    inst.state = 'unsupported';
    render(<InstallBanner />);
    expect(screen.queryByText('Add RevOps to your home screen')).toBeNull();
    inst.state = 'available';
    act(() => inst.watchers.forEach((fn) => fn()));
    expect(screen.getByText('Add RevOps to your home screen')).not.toBeNull();
    inst.state = 'unsupported';
    act(() => inst.watchers.forEach((fn) => fn()));
    expect(screen.queryByText('Add RevOps to your home screen')).toBeNull();
  });

  it('Not now hides it, keeps that in localStorage under install-banner, and a later visit stays quiet', () => {
    const { unmount } = render(<InstallBanner />);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText('Add RevOps to your home screen')).toBeNull();
    expect(window.localStorage.getItem('install-banner')).not.toBeNull();
    unmount();
    const again = render(<InstallBanner />);
    expect(again.container.textContent).toBe('');
  });

  it('never shows when storage throws, and Not now still works when only the write throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const blocked = render(<InstallBanner />);
    expect(blocked.container.textContent).toBe('');
    blocked.unmount();

    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    render(<InstallBanner />);
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText('Add RevOps to your home screen')).toBeNull();
  });
});
