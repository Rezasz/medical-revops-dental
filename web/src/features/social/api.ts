import type { SocialAccountView, SocialApi } from '@contracts';
import { api } from '../../lib/api';

// The Connected accounts tab's server calls (plan FD-77): Part 1's `/api/social/accounts` routes. `SocialClient` is the
// one place a test stands in for the server: a component takes it and defaults to the real calls.

type Listing = SocialApi['GET /api/social/accounts']['res'];
type Settings = SocialApi['PUT /api/social/accounts/:id/settings']['body'];

export interface SocialClient {
  accounts(): Promise<Listing>;
  /** admins only; answers every account */
  connect(id: string): Promise<SocialAccountView[]>;
  /** admins only; turns both toggles off; answers every account */
  disconnect(id: string): Promise<SocialAccountView[]>;
  /** admins only */
  settings(id: string, change: Settings): Promise<SocialAccountView>;
}

export const socialClient: SocialClient = {
  accounts: () => api('GET /api/social/accounts'),
  connect: async (id) => (await api('POST /api/social/accounts/:id/connect', { params: { id } })).accounts,
  disconnect: async (id) => (await api('POST /api/social/accounts/:id/disconnect', { params: { id } })).accounts,
  settings: async (id, change) => (await api('PUT /api/social/accounts/:id/settings', { params: { id }, body: change })).account,
};
