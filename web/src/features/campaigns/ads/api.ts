import type { AdCampaignRow, AdPlatform, AdsApi, AdsOverview, SitePageSummary } from '@contracts';
import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../../../lib/api';
import { adsFailureCode } from './ads';

// The Paid ads tab's server calls (plan FD-73): Part 2's `/api/ads` routes, and the website's pages for the create
// form's landing page. `AdsClient` is the one place a test stands in for the server.

export interface AdsClient {
  overview(platform: AdPlatform | null): Promise<AdsOverview>;
  /** admins only */
  create(body: AdsApi['POST /api/ads/campaigns']['body']): Promise<{ campaign: AdCampaignRow }>;
  /** admins only */
  status(id: string, status: 'on' | 'off'): Promise<{ campaign: AdCampaignRow }>;
  pages(): Promise<SitePageSummary[]>;
}

export const adsClient: AdsClient = {
  overview: (platform) => api('GET /api/ads/overview', { query: platform === null ? {} : { platform } }),
  create: (body) => api('POST /api/ads/campaigns', { body }),
  status: (id, status) => api('POST /api/ads/campaigns/:id/status', { params: { id }, body: { status } }),
  pages: async () => (await api('GET /api/site/pages')).pages,
};

interface Snapshot {
  view: AdsOverview | null;
  /** the last read failed; `view` is then the last answer, or null */
  failed: boolean;
  /** the chip selected: null is all platforms */
  platform: AdPlatform | null;
}

/**
 * One copy of the overview for the page: the header's Create campaign, the tab and the phone card all read it, and a
 * write reloads it. It reads when something starts showing it, when the chip changes, and after a write.
 */
export function createAdsStore(client: AdsClient) {
  let snap: Snapshot = { view: null, failed: false, platform: null };
  const listeners = new Set<() => void>();
  const emit = (next: Snapshot): void => {
    snap = next;
    listeners.forEach((fn) => fn());
  };
  let users = 0;
  // Each read is numbered: an answer that lands after a later read began is stale and dropped.
  let reads = 0;

  const load = async (): Promise<void> => {
    reads += 1;
    const mine = reads;
    const platform = snap.platform;
    try {
      const view = await client.overview(platform);
      if (mine === reads) emit({ ...snap, view, failed: false });
    } catch (err) {
      console.warn('ads overview load failed', adsFailureCode(err));
      if (mine === reads) emit({ ...snap, failed: true });
    }
  };

  return {
    get: (): Snapshot => snap,
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Begin showing the overview: the first user reads it. Returns the stop. */
    start(): () => void {
      users += 1;
      if (users === 1) void load();
      return () => {
        users -= 1;
      };
    },
    /** A chip: the rows, tiles and speed narrow to one platform; the chips themselves never do. */
    setPlatform(platform: AdPlatform | null): void {
      if (platform === snap.platform) return;
      emit({ ...snap, platform });
      void load();
    },
    reload: load,
    client,
  };
}

export type AdsStore = ReturnType<typeof createAdsStore>;

export const adsStore: AdsStore = createAdsStore(adsClient);

/** The overview, read while the component is mounted. */
export function useAds(store: AdsStore = adsStore): Snapshot {
  useEffect(() => store.start(), [store]);
  return useSyncExternalStore(store.subscribe, store.get);
}
