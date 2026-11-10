import type { AgentCardData } from '@contracts';
import { lazy, Suspense, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { practiceToday } from '../../lib/format';

// Recharts lives in the reports chunk; the list should not wait for it.
const AgentCard = lazy(() => import('../reports/AgentCard').then((m) => ({ default: m.AgentCard })));

const DAYS = 30;

/** YYYY-MM-DD minus n days, on the calendar (Phoenix has no DST, so plain UTC date maths is exact). */
export function daysBefore(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** The signed-in agent's own card for the last 30 days; hidden if it cannot load. */
export function MyCard() {
  const [data, setData] = useState<AgentCardData | null>(null);
  useEffect(() => {
    const to = practiceToday();
    api('GET /api/reports/me', { query: { from: daysBefore(to, DAYS - 1), to } })
      .then(setData)
      .catch(() => setData(null));
  }, []);
  if (!data) return null;
  return (
    <Suspense fallback={null}>
      <AgentCard data={data} />
    </Suspense>
  );
}
