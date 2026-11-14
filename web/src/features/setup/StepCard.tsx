import type { ChecklistItemView, ChecklistStepView } from '@contracts';
import { Check } from 'lucide-react';
import { Link } from '../../app/router';
import { Tag } from '../../ui';
import { fixLink } from '../assistant-setup/model';
import { articleForItem } from '../help/articles';
import type { stepState } from './model';

/** The box is display only: the configuration ticks it, never a click. */
function Row({ item, patterns }: { item: ChecklistItemView; patterns: string[] }) {
  const fix = fixLink(item, patterns);
  const article = articleForItem(item.id);
  return (
    <li className="sp-item">
      <span className={`sp-box ${item.done ? 'sp-box--done' : ''}`} role="img" aria-label={item.done ? 'Done' : 'Not done'}>
        {item.done && <Check size={13} strokeWidth={3} aria-hidden />}
      </span>
      <span className="sp-item__text">
        <span className="sp-item__label">
          {item.label}
          {item.optional && <Tag tone="muted">Optional</Tag>}
          {item.badge === 'no_baa' && <Tag tone="orange">No BAA {'—'} not for real patients</Tag>}
        </span>
        <span className="sp-item__detail">{item.detail}</span>
        {/* Above the fix link's row-wide box, so it takes its own clicks. */}
        {article && (
          <Link className="sp-how" to={`/help/${article.slug}`}>
            How?
          </Link>
        )}
      </span>
      {/* The link's box covers the whole row, so any line takes you there. */}
      {fix && (
        <Link className="sp-fix" to={fix.path}>
          {fix.label}
        </Link>
      )}
    </li>
  );
}

/** One of the six steps (design 23): its number and purpose on the left, its items on the right. */
export function StepCard({ step, state, patterns }: { step: ChecklistStepView; state: ReturnType<typeof stepState>; patterns: string[] }) {
  return (
    <section className={`card sp-step sp-step--${state}`} aria-label={`Step ${step.n}: ${step.title}`}>
      <div className="sp-step__lead">
        <div className="sp-step__top">
          <span className="sp-num">
            {state === 'done' ? <Check size={14} strokeWidth={3} aria-label="All done" /> : String(step.n).padStart(2, '0')}
          </span>
          <span className="sp-step__count">
            {step.done}/{step.total}
          </span>
        </div>
        <h2 className="sp-step__title">{step.title}</h2>
        <p className="sp-step__blurb">{step.blurb}</p>
      </div>
      <ul className="sp-items">
        {step.items.map((item) => (
          <Row key={item.id} item={item} patterns={patterns} />
        ))}
      </ul>
    </section>
  );
}
