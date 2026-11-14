import type { SetupChecklist } from '@contracts';
import { useEffect, useRef, useState } from 'react';
import { ADMIN_ROUTES } from '../../app/routes';
import { Link, usePathname } from '../../app/router';
import { serverNowMs } from '../../lib/clock';
import { fixLink } from '../assistant-setup/model';
import { fetchChecklist } from './api';
import { progressText, shouldRefresh } from './model';
import './setup.css';

/** The page's own path: the card and a next item without a screen both lead here. */
const SETUP_PATH = '/setup';

/**
 * The sidebar's setup progress (admins only; the Shell renders it for them alone). It asks on a route change, at most
 * every 30 s, and shows no error: a failed read, or nothing left to do, hides the card.
 */
export function SetupProgressCard() {
  const path = usePathname();
  const [checklist, setChecklist] = useState<SetupChecklist | null>(null);
  const lastMs = useRef<number | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const now = serverNowMs();
    if (lastMs.current !== null && !shouldRefresh(lastMs.current, now)) return;
    lastMs.current = now;
    fetchChecklist().then(
      (c) => mounted.current && setChecklist(c),
      () => {
        if (!mounted.current) return;
        // Nothing to show, and the next route change tries again.
        lastMs.current = null;
        setChecklist(null);
      },
    );
  }, [path]);

  if (!checklist?.next) return null;
  const percent = checklist.total === 0 ? 0 : Math.round((checklist.done / checklist.total) * 100);
  const patterns = ADMIN_ROUTES.map((r) => r.pattern);
  const to = fixLink(checklist.next, patterns)?.path ?? SETUP_PATH;
  return (
    <div className="spc" aria-label="Setup progress">
      <Link className="spc__head" to={SETUP_PATH}>
        <span className="spc__title">Setup progress</span>
        <span className="spc__count">{progressText(checklist)}</span>
      </Link>
      <div className="spc__bar" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={checklist.total} aria-valuenow={checklist.done}>
        <span className="spc__fill" style={{ width: `${percent}%` }} />
      </div>
      <Link className="spc__next" to={to}>
        Next: {checklist.next.label}
      </Link>
    </div>
  );
}
