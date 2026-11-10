import { useEffect, useState } from 'react';
import { LoginPage } from '../features/login';
import { api } from '../lib/api';
import { loadLeadTypes } from '../lib/leadTypes';
import { setBadge, syncPush } from '../lib/push';
import { DESK_SPLIT_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { Spinner } from '../ui';
import { ADMIN_ROUTES, AGENT_ROUTES } from './routes';
import { matchPath, navigate, usePathname } from './router';
import { SessionProvider, useSession } from './session';
import { Shell, type ShellUser } from './Shell';

function Routes() {
  const { me, loading } = useSession();
  const path = usePathname();
  const split = useMediaQuery(DESK_SPLIT_QUERY);
  const home = me?.role === 'agent' ? '/my-leads' : '/leads';
  const routes = me?.role === 'agent' ? AGENT_ROUTES : ADMIN_ROUTES;
  const match = routes
    .map((r) => ({ r, params: matchPath(r.pattern, path) }))
    .find((m) => m.params !== null);

  const role = me?.role;
  const [inbox, setInbox] = useState(0);
  useEffect(() => {
    if (!role) return;
    void syncPush();
    void loadLeadTypes();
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
  if (!match) return <Spinner />;
  const user: ShellUser = me.role === 'agent'
    ? { name: `${me.agent.first_name} ${me.agent.last_name}`.trim(), roleLabel: 'Agent', role: 'agent' }
    : { name: 'Admin', roleLabel: 'Administrator', role: 'admin' };
  return (
    <Shell title={(split && match.r.deskTitle) || match.r.title} back={match.r.back} user={user} badges={{ inbox }}>
      {match.r.render(match.params ?? {})}
    </Shell>
  );
}

export function App() {
  return (
    <SessionProvider>
      <Routes />
    </SessionProvider>
  );
}
