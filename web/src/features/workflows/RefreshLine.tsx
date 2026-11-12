import { refreshLine } from './model';
import { useBrowserNow } from './useLiveData';

/** "Updated 12 s ago", with "Couldn't refresh · retrying" beside it while the last refresh failed. It ticks on its own so the page around it does not. */
export function RefreshLine({ fetchedAt, failed }: { fetchedAt: number | null; failed: boolean }) {
  const now = useBrowserNow();
  const line = refreshLine(fetchedAt, failed, now);
  if (!line.updated && !line.problem) return null;
  return (
    <p className="wf-refresh muted small">
      {line.updated && <span>{line.updated}</span>}
      {line.problem && <span className="wf-refresh__problem" role="status">{line.problem}</span>}
    </p>
  );
}
