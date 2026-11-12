import type { TodayResponse } from '@contracts';
import { Card, Empty } from '../../ui';
import { gapLine, hm, openTimeTile } from './model';

/** Today's free chair time per provider, each gap with its block kind and its waitlist fill. */
export function OpenTime({ today }: { today: TodayResponse }) {
  const o = today.open_time;
  const providers = o.ok ? o.value.providers.filter((p) => p.gaps.length > 0) : [];
  return (
    <Card className="today-card today-opentime" title={<h2>Open chair time</h2>}>
      {!o.ok ? (
        <Empty>{openTimeTile(today).line}.</Empty>
      ) : providers.length === 0 ? (
        <Empty>No open time left today.</Empty>
      ) : (
        <div className="today-open">
          {providers.map((p) => (
            <section key={p.provider_id} className="today-open__provider">
              <h3 className="today-open__name">
                <span dir="auto">{p.name}</span>
                <span className="today-mono muted">{hm(p.minutes)}</span>
              </h3>
              <ul className="today-list">
                {p.gaps.map((g) => {
                  const line = gapLine(g);
                  return (
                    <li key={`${g.start}-${g.end}`} className="today-gap">
                      <span className="today-mono">{line.when}</span>
                      <span className="muted small">{line.kind}</span>
                      {line.fill && <span className={`today-gap__fill today-gap__fill--${g.fill?.state ?? 'none'}`}>{line.fill}</span>}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Card>
  );
}
