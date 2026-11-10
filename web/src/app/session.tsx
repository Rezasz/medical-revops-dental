import type { MeResponse } from '@contracts';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, onUnauthorized } from '../lib/api';
import { forgetPush } from '../lib/push';
import { navRoleOf, type NavRole } from './nav';

interface Session {
  /** null while signed out */
  me: MeResponse | null;
  loading: boolean;
  /** re-reads /api/auth/me (call after signing in) */
  refresh(): Promise<MeResponse | null>;
  signOut(): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export interface SessionView {
  /** whose pages and nav: the owner and staff admins are `admin` */
  role: NavRole;
  home: string;
  name: string;
  roleLabel: string;
}

/** How the app shows a signed-in user. Rights are the server's to enforce; this only picks pages and labels. */
export function sessionView(me: MeResponse): SessionView {
  const role = navRoleOf(me.user);
  // Both roles land on Patients until the inbox screen arrives.
  const home = '/patients';
  if (me.user.kind === 'owner') return { role, home, name: me.name ?? 'Owner', roleLabel: 'Owner (break-glass)' };
  return { role, home, name: me.name ?? '', roleLabel: role === 'admin' ? 'Admin' : 'Staff' };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api('GET /api/auth/me');
      setMe(next);
      return next;
    } catch {
      setMe(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    await forgetPush();
    await api('POST /api/auth/logout').catch(() => {});
    setMe(null);
  }, []);

  useEffect(() => {
    void refresh();
    return onUnauthorized(() => setMe(null));
  }, [refresh]);

  return <SessionContext.Provider value={{ me, loading, refresh, signOut }}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession outside SessionProvider');
  return ctx;
}
