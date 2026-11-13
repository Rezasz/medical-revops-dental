import type { DemoNotice } from '@contracts';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { NoticeRange } from './model';

/** The demo history inside a range, read when the range changes. A failure shows no note: the page does not depend on it. */
export function useDemoNotice(range: NoticeRange | null): DemoNotice | null {
  const [notice, setNotice] = useState<DemoNotice | null>(null);
  const from = range?.from ?? null;
  const to = range?.to ?? null;
  useEffect(() => {
    setNotice(null);
    if (from === null || to === null) return;
    let alive = true;
    api('GET /api/demo/notice', { query: { from, to } }).then(
      (r) => alive && setNotice(r.notice),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [from, to]);
  return notice;
}
