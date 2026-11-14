import { useEffect, useState } from 'react';
import { LoginPage } from '../features/login';
import { ChangePasswordPage } from '../features/login/ChangePassword';
import { api } from '../lib/api';
import { setBadge, syncPush } from '../lib/push';
import { DESK_SPLIT_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { Spinner } from '../ui';
import { ADMIN_ROUTES, STAFF_ROUTES } from './routes';
import { matchPath, navigate, usePathname } from './router';
import { SessionProvider, sessionView, useSession } from './session';
import { Maintenance } from './Maintenance';
import { Shell, type ShellUser } from './Shell';

function Routes() {
  const { me, loading } = useSession();
  const path = usePathname();
  const split = useMediaQuery(DESK_SPLIT_QUERY);
  const view = me ? sessionView(me) : null;
  const home = view?.home ?? '/today';
  const routes = view?.role === 'staff' ? STAFF_ROUTES : ADMIN_ROUTES;
  const match = routes
    .map((r) => ({ r, params: matchPath(r.pattern, path) }))
    .find((m) => m.params !== null);

  // A member holding a temporary password reaches nothing but the change-password screen, so nothing else is loaded.
  const role = me?.must_change ? undefined : view?.role;
  const [inbox, setInbox] = useState(0);
  useEffect(() => {
    if (!role) return;
    void syncPush();
    // The icon badge: refreshed while the app is open; pushes update it while it is closed.
    const tick = () => {
      if (document.visibilityState === 'visible') {
        api('GET /api/badge').then((r) => {
          setBadge(r.count);
          setInbox(r.count);
        }, () => {});
      }
    };
    tick();
    const timer = setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      setBadge(0);
      setInbox(0);
    };
  }, [role]);

  useEffect(() => {
    if (loading) return;
    if (!me && path !== '/login') navigate('/login', { replace: true });
    else if (me && (path === '/login' || !match)) navigate(home, { replace: true });
  }, [loading, me, path, match, home]);

  if (loading) return <Spinner />;
  if (!me) return <LoginPage />;
  if (me.must_change) return <ChangePasswordPage />;
  if (!match) return <Spinner />;
  const shown = sessionView(me);
  const user: ShellUser = { name: shown.name, roleLabel: shown.roleLabel, role: shown.role };
  return (
    <Shell title={(split && match.r.deskTitle) || match.r.title} back={match.r.back} route={match.r} user={user} badges={{ inbox }}>
      {match.r.render(match.params ?? {})}
    </Shell>
  );
}

export function App() {
  return (
    <SessionProvider>
      <Routes />
      <Maintenance />
    </SessionProvider>
  );
}
