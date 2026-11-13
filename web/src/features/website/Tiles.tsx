import type { SiteStats } from '@contracts';
import { sparkPoints, tileTexts } from './model';

const SPARK_W = 120;
const SPARK_H = 28;

/** The 30 days of visitors as a line; decoration only, since the tile's number says it. */
function Sparkline({ values }: { values: number[] }) {
  const points = sparkPoints(values, SPARK_W, SPARK_H);
  if (points === '') return null;
  return (
    <svg className="website-spark" viewBox={`0 -2 ${SPARK_W} ${SPARK_H + 4}`} preserveAspectRatio="none" aria-hidden focusable="false">
      <polyline points={points} />
    </svg>
  );
}

/** The site's four 30-day numbers (`GET /api/site/stats`): two by two on a phone, one row from 768 px. */
export function Tiles({ stats }: { stats: SiteStats }) {
  return (
    <div className="website-tiles">
      {tileTexts(stats).map((t) => (
        <div key={t.key} className={`website-tile ${t.gradient ? 'website-tile--grad' : ''}`}>
          <span className="website-tile__label">{t.label}</span>
          <span className="website-tile__value">{t.value}</span>
          {t.key === 'visitors' && <Sparkline values={stats.trend.map((d) => d.visitors)} />}
        </div>
      ))}
    </div>
  );
}
