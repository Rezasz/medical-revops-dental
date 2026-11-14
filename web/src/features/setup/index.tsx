import type { SetupChecklist } from '@contracts';
import { useEffect, useState } from 'react';
import { ADMIN_ROUTES } from '../../app/routes';
import { errorMessage } from '../../lib/api';
import { Notice, Spinner } from '../../ui';
import { fetchChecklist } from './api';
import { eyebrow, progressText, stepState } from './model';
import { StepCard } from './StepCard';
import './setup.css';

/**
 * The setup checklist (spec §6.11, plan FD-81, design 23): six steps of items, each ticked by the configuration at the
 * moment the page loads, never by a click. Admins only (the route refuses staff).
 */
export function SetupPage() {
  const [checklist, setChecklist] = useState<SetupChecklist | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A fix link shows only when this build has its page.
  const patterns = ADMIN_ROUTES.map((r) => r.pattern);

  useEffect(() => {
    let live = true;
    fetchChecklist().then(
      (c) => live && setChecklist(c),
      (err: unknown) => live && setError(errorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  if (!checklist) return <div className="sp">{error ? <Notice tone="error">The checklist could not load: {error}</Notice> : <Spinner />}</div>;

  const finished = checklist.next === null;
  const percent = checklist.total === 0 ? 0 : Math.round((checklist.done / checklist.total) * 100);
  return (
    <div className="sp">
      <header className="sp-head">
        <p className="sp-eyebrow">{eyebrow(checklist)}</p>
        <h1 className="sp-heading">
          {finished ? (
            'Your front desk is set up.'
          ) : (
            <>
              Five steps to a front desk <span className="sp-heading__accent">that runs itself.</span>
            </>
          )}
        </h1>
        <p className="sp-lead">Each box ticks itself when the setting is in place. Click any line to go there.</p>
        <div className="sp-progress">
          <div className="sp-bar" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={checklist.total} aria-valuenow={checklist.done}>
            <span className="sp-bar__fill" style={{ width: `${finished ? 100 : percent}%` }} />
          </div>
          <span className="sp-progress__count">{progressText(checklist)}</span>
        </div>
      </header>
      <div className="sp-steps">
        {checklist.steps.map((step) => (
          <StepCard key={step.id} step={step} state={stepState(step, checklist.steps)} patterns={patterns} />
        ))}
      </div>
    </div>
  );
}
