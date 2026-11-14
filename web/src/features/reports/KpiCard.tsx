import { ChevronDown, CircleDashed } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from '../../app/router';
import { CHART_ANIMATION_MS, useLoadAnimation } from '../../ui/charts/ChartFrame';
import { Sparkline } from '../../ui/charts/Sparkline';
import { countsLine, fixLink, partsOf, reasonText, valueText, type HeroItem } from './kpi-model';

/** The figure, counting up from 0 over the load animation's time while `animate` holds, and still afterwards. */
function useCountUp(target: number, animate: boolean): number {
  const [shown, setShown] = useState(animate ? 0 : target);
  useEffect(() => {
    if (!animate) {
      setShown(target);
      return;
    }
    let frame = 0;
    let from: number | null = null;
    const step = (at: number) => {
      from ??= at;
      const t = Math.min(1, (at - from) / CHART_ANIMATION_MS);
      setShown(target * (1 - (1 - t) ** 3));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, animate]);
  return shown;
}

/** "How we count": a button that opens how the figure is counted and where it comes from; Escape or a press elsewhere closes it. */
function HowWeCount({ how, source }: { how: string; source: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onPress = (e: PointerEvent) => e.target instanceof Node && box.current?.contains(e.target) !== true && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPress);
    };
  }, [open]);
  return (
    <div className="rpt-kpi-how" ref={box}>
      <button type="button" className="rpt-kpi-how__button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        How we count
        <ChevronDown size={14} aria-hidden className={open ? 'rpt-kpi-how__chevron rpt-kpi-how__chevron--open' : 'rpt-kpi-how__chevron'} />
      </button>
      {open && (
        <div className="rpt-kpi-pop" id={id} role="group" aria-label="How we count">
          <p className="rpt-kpi-pop__how">{how}</p>
          <p className="rpt-kpi-pop__source">
            Source: <b>{source}</b>
          </p>
        </div>
      )}
    </div>
  );
}

function Figure({ item, countUp }: { item: HeroItem; countUp: boolean }) {
  const { view, delta } = item;
  // Decided when the card mounts: a re-render in the middle of the count must not cut it short.
  const [plays] = useState(countUp);
  const animate = useLoadAnimation(true) && plays;
  const v = view.value;
  const shown = useCountUp(v.state === 'ok' ? v.value : 0, animate);
  if (v.state !== 'ok') return null;
  // A range or month figure with no earlier period to compare shows a dash, never an arrow. Other windows have no delta.
  const comparable = view.window === 'range' || view.window === 'month';
  return (
    <div className="rpt-kpi-card__figure">
      <span className="rpt-kpi-card__value">{valueText(shown, v.unit)}</span>
      {delta !== null ? (
        <span className={`rpt-kpi-delta rpt-kpi-delta--${delta.tone}`} title={`Against ${delta.vs}`}>
          {delta.text}
        </span>
      ) : (
        comparable && (
          <span className="rpt-kpi-delta rpt-kpi-delta--none" title="No earlier period to compare">
            —
          </span>
        )
      )}
    </div>
  );
}

/**
 * One KPI: the figure (counting up), its label and window, the delta, "312 of 412 conversations", its parts and "How we count".
 * A figure that is not there keeps the card, dashed, with the reason in words and the link to what fixes it.
 */
export function KpiCard({ item, hero = false, countUp = true }: { item: HeroItem; hero?: boolean; /** false once the tab has shown a report: a new range shows its figures at once */ countUp?: boolean }) {
  const { view, spark } = item;
  const v = view.value;
  const fix = fixLink(view);
  const counts = countsLine(view);
  const parts = partsOf(view);
  return (
    <article className={`rpt-kpi-card${hero ? ' rpt-kpi-card--hero' : ''}${v.state === 'unavailable' ? ' rpt-kpi-card--off' : ''}`}>
      <header className="rpt-kpi-card__head">
        <h3 className="rpt-kpi-card__label">{view.label}</h3>
        <span className="rpt-kpi-card__window">{view.window_label}</span>
      </header>
      {v.state === 'ok' ? (
        <>
          <Figure item={item} countUp={countUp} />
          {counts !== null && <p className="rpt-kpi-card__counts">{counts}</p>}
          {parts.length > 0 && (
            <ul className="rpt-kpi-parts">
              {parts.map((p) => (
                <li key={p.label} className="rpt-kpi-parts__row">
                  <span>{p.label}</span>
                  <b>{p.text}</b>
                </li>
              ))}
            </ul>
          )}
          {spark !== null && <Sparkline values={spark} label={`${view.label}, by week, over the last 13 weeks`} />}
        </>
      ) : (
        <div className="rpt-kpi-off">
          <CircleDashed size={20} aria-hidden className="rpt-kpi-off__icon" />
          <p className="rpt-kpi-off__why">{v.detail === '' ? reasonText(v.reason) : v.detail}</p>
          {fix !== null && (
            <Link to={fix.href} className="rpt-kpi-off__fix">
              {fix.label}
            </Link>
          )}
        </div>
      )}
      <HowWeCount how={view.how} source={view.source} />
    </article>
  );
}
