import type { ReactElement, ReactNode } from 'react';
import { BAR_QUERY, useMediaQuery } from '../lib/useMediaQuery';

/**
 * A page or an editor that stays on the desktop: below 768px a note replaces it (and nothing of it is rendered, so no
 * form or request starts); from 768px the children render as they are. `what` reads as "the cadence editor".
 */
export function DeskOnly({ what, children }: { what: string; children: ReactNode }): ReactElement {
  const phone = useMediaQuery(BAR_QUERY);
  if (!phone) return <>{children}</>;
  return (
    <p className="muted" role="note">
      Edit {what} on a computer.
    </p>
  );
}
