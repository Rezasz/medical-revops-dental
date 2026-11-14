// @vitest-environment jsdom
// The offline banner: a status line while the browser reports no network, gone when it is back.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflineBanner } from './OfflineBanner';

function stubOnline(on: boolean): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the offline banner', () => {
  it('says nothing sends while offline, as a status, and goes on reconnect', () => {
    stubOnline(false);
    render(<OfflineBanner />);
    const banner = screen.getByRole('status');
    expect(banner.textContent).toBe("You're offline. Nothing sends until you're back.");
    stubOnline(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByRole('status')).toBeNull();
    stubOnline(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByRole('status').textContent).toContain('offline');
  });

  it('draws nothing while online', () => {
    stubOnline(true);
    render(<OfflineBanner />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
