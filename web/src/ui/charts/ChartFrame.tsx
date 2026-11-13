import type { TooltipContentProps } from 'recharts';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Segmented } from '../index';
import './charts.css';

type View = 'chart' | 'table';

/** One chart's card: its title and subtitle, a legend when there are two series or more, and the Chart | Table toggle. */
export function ChartFrame({ title, sub, legend, table, children }: {
  title: string;
  sub?: string;
  legend?: { label: string; color: string }[];
  /** the same numbers as the chart, for the Table view and for anyone who cannot read a chart */
  table: { columns: string[]; rows: (string | number)[][] };
  children: ReactNode;
}) {
  const [view, setView] = useState<View>('chart');
  return (
    <section className="chart-frame">
      <header className="chart-frame__head">
        <div className="chart-frame__titles">
          <h3 className="chart-frame__title">{title}</h3>
          {sub !== undefined && <p className="chart-frame__sub">{sub}</p>}
        </div>
        <div className="chart-frame__toggle">
          <Segmented<View>
            label={`${title}: chart or table`}
            value={view}
            onChange={setView}
            options={[
              { value: 'chart', label: 'Chart' },
              { value: 'table', label: 'Table' },
            ]}
          />
        </div>
      </header>
      {view === 'chart' ? (
        <>
          {legend !== undefined && legend.length >= 2 && (
            <ul className="chart-legend">
              {legend.map((l) => (
                <li key={l.label} className="chart-legend__item">
                  <span className="chart-legend__swatch" style={{ background: l.color }} aria-hidden />
                  {l.label}
                </li>
              ))}
            </ul>
          )}
          {children}
        </>
      ) : (
        <div className="chart-table-wrap">
          <table className="chart-table">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                {table.columns.map((c, i) => (
                  <th key={`${i}-${c}`} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, i) => (i === 0 ? <th key={i} scope="row">{cell}</th> : <td key={i}>{cell}</td>))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * recharts' tooltip content: the hovered label, then one row per series with its swatch, name and value.
 * It takes recharts' default value and name types: `<Tooltip>`'s `content` prop is not generic. `swatches` names a colour per series where the bar's own fill is a gradient, which has no single colour to show.
 */
export function ChartTooltip({ active, payload, label, swatches, format }: TooltipContentProps & {
  swatches?: Record<string, string>;
  format?: (value: number, name: string) => string;
}) {
  if (!active || payload.length === 0) return null;
  return (
    <div className="chart-tooltip" role="status">
      {label !== undefined && <p className="chart-tooltip__label">{label}</p>}
      <ul className="chart-tooltip__rows">
        {payload.map((p) => {
          const name = String(p.name ?? p.dataKey ?? '');
          const value = typeof p.value === 'number' ? p.value : Number(p.value);
          const own = typeof p.color === 'string' && !p.color.startsWith('url(') ? p.color : undefined;
          return (
            <li key={name} className="chart-tooltip__row">
              <span className="chart-legend__swatch" style={{ background: swatches?.[name] ?? own }} aria-hidden />
              <span className="chart-tooltip__name">{name}</span>
              <b className="chart-tooltip__value">{format ? format(value, name) : value}</b>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribe(fn: () => void): () => void {
  const mql = window.matchMedia(REDUCED_MOTION);
  mql.addEventListener('change', fn);
  return () => mql.removeEventListener('change', fn);
}

/** Whether the viewer asked for less motion; false where the browser cannot say. */
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  );
}

/** How long a chart's one load animation may take; also when it counts as played. */
export const CHART_ANIMATION_MS = 800;

/**
 * True for a chart's first load only: once `ready` has held for the animation time, the chart stops animating, so a new
 * range redraws without replaying it. Always false under prefers-reduced-motion.
 */
export function useLoadAnimation(ready: boolean): boolean {
  const reduced = usePrefersReducedMotion();
  const [played, setPlayed] = useState(false);
  useEffect(() => {
    if (!ready || played) return;
    const timer = setTimeout(() => setPlayed(true), CHART_ANIMATION_MS + 200);
    return () => clearTimeout(timer);
  }, [ready, played]);
  return !reduced && !played;
}
