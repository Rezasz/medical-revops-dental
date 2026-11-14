import type { DemoResetView } from '@contracts';
import { useEffect, useState } from 'react';
import { api, onMaintenance } from '../lib/api';
import { POLL_MS } from '../features/demo/night';
import { maintenanceText } from '../features/settings/reset-model';
import { ResetSteps } from '../features/settings/ResetSteps';
import { Spinner } from '../ui';
import './maintenance.css';

/**
 * The screen over the app while the demo resets (FD-87). It stays out of sight until a request is answered 503 `resetting`;
 * then it asks the reset's state every 2 seconds (the one route maintenance lets through) and says the step. The page reloads
 * once the app is serving again: from the history step on (maintenance ends before it) or when the reset ends in any way.
 */
export function Maintenance({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const [active, setActive] = useState(false);
  const [view, setView] = useState<DemoResetView | null>(null);

  useEffect(() => onMaintenance(() => setActive(true)), []);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let reloaded = false;
    const poll = async (): Promise<void> => {
      try {
        const { reset } = await api('GET /api/demo/reset');
        if (!alive) return;
        setView(reset);
        if (!reloaded && (reset.state !== 'running' || reset.step === 'history')) {
          reloaded = true;
          reload();
        }
      } catch {
        // The server may be restarting: keep asking
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // `reload` is a page action, not a dependency to restart the polling on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  if (!active) return null;
  const text = maintenanceText(view);
  return (
    <div className="maintenance" role="alertdialog" aria-modal="true" aria-labelledby="maintenance-title" aria-describedby="maintenance-detail">
      <div className="maintenance__card">
        <Spinner />
        <h2 id="maintenance-title">{text.title}</h2>
        {view !== null && view.state === 'running' && <ResetSteps view={view} />}
        <p id="maintenance-detail" className="muted">
          {text.detail}
        </p>
      </div>
    </div>
  );
}
