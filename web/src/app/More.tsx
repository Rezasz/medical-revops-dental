import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { BAR_QUERY, useMediaQuery } from '../lib/useMediaQuery';
import { Button } from '../ui';
import { navFor } from './nav';
import { moreSections } from './phone';
import { Link, navigate } from './router';
import { sessionView, useSession } from './session';

// The approval kinds that put a row under "Needs a decision", each with the surface that clears it.
const DECISIONS = [
  { check: 'review_reply_approval', label: 'Reviews', to: '/reputation?filter=needs_reply' },
  { check: 'content_approval', label: 'Approve content', to: '/content?status=in_review' },
] as const;

/** Open items per kind. A count that failed is left out, so its row stays hidden and no error is drawn. */
type Check = (typeof DECISIONS)[number]['check'];

function useDecisionCounts(on: boolean): Partial<Record<Check, number>> {
  const [counts, setCounts] = useState<Partial<Record<Check, number>>>({});
  useEffect(() => {
    if (!on) return;
    let live = true;
    for (const { check } of DECISIONS) {
      api('GET /api/exceptions', { query: { check, state: 'open' } }).then(
        (r) => live && setCounts((c) => ({ ...c, [check]: r.total })),
        () => {},
      );
    }
    return () => {
      live = false;
    };
  }, [on]);
  return counts;
}

/** The phone's fifth tab: what needs a decision, then every page the bar does not carry, then Sign out. From 768 px it goes to Today. */
export function MorePage() {
  const { me, signOut } = useSession();
  const phone = useMediaQuery(BAR_QUERY);
  const counts = useDecisionCounts(phone);
  useEffect(() => {
    if (!phone) navigate('/today', { replace: true });
  }, [phone]);
  if (!me || !phone) return null;

  const sections = moreSections(navFor(sessionView(me).role).flatMap((g) => g.items));
  const decisions = DECISIONS.flatMap((d) => ((counts[d.check] ?? 0) > 0 ? [{ ...d, count: counts[d.check] ?? 0 }] : []));
  return (
    <div className="more">
      {decisions.length > 0 && (
        <section className="more__section">
          <h2 className="section-label">Needs a decision</h2>
          <div className="more__list">
            {decisions.map((d) => (
              <Link key={d.check} to={d.to} className="more__row">
                <span className="more__dot" aria-hidden />
                <span className="more__label">{d.label}</span>
                <span className="more__count">{d.count}</span>
                <ChevronRight size={18} aria-hidden />
              </Link>
            ))}
          </div>
        </section>
      )}
      {sections.map((s) => (
        <section key={s.id} className="more__section">
          <h2 className="section-label">{s.label}</h2>
          <div className="more__list">
            {s.items.map((i) => (
              <Link key={i.path} to={i.path} className="more__row">
                <i.icon size={18} aria-hidden />
                <span className="more__label">{i.label}</span>
                <ChevronRight size={18} aria-hidden />
              </Link>
            ))}
          </div>
        </section>
      ))}
      <Button variant="secondary" block onClick={() => void signOut()}>
        Sign out
      </Button>
      <p className="muted small more__note">Scenarios, website editing, ads and setup live on the desktop dashboard.</p>
    </div>
  );
}
