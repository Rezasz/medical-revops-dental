import type { DemoResetView } from '@contracts';
import { Check } from 'lucide-react';
import { Spinner } from '../../ui';
import { resetSteps } from './reset-model';
import './demo-data.css';

/** The reset's steps as a list: a check for each one done, a spinner at the current one (FD-87). */
export function ResetSteps({ view }: { view: DemoResetView }) {
  return (
    <ol className="reset-steps">
      {resetSteps(view).map((row) => (
        <li key={row.step} data-mark={row.mark} aria-current={row.mark === 'current' ? 'step' : undefined}>
          <span className="reset-steps__mark" aria-hidden>
            {row.mark === 'done' ? <Check size={16} /> : row.mark === 'current' ? <Spinner /> : null}
          </span>
          {row.label}
        </li>
      ))}
    </ol>
  );
}
