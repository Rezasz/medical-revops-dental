import type { RunRow } from '@contracts';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from '../../app/router';
import { serverNow } from '../../lib/clock';
import { errorMessage } from '../../lib/api';
import { Button, Notice, Sheet, Spinner } from '../../ui';
import { fetchRuns, workflowPath } from './api';
import { nodeQuery } from './cadenceFlow';
import { runLine, WORDS, type DrawerInfo, type RunLine } from './model';

/** What a drawer shows: its explanation, who is there (when the node has a list), an error, and Load more. */
export function DrawerBody({ info, rows, loading, error, more, onMore, editHref }: {
  info: DrawerInfo;
  /** null for a node with no list */
  rows: RunLine[] | null;
  loading: boolean;
  error: string | null;
  more: boolean;
  onMore: () => void;
  /** set for an admin on a step: where Edit this step goes */
  editHref: string | null;
}) {
  return (
    <div className="wf-drawer__body">
      {info.lines.map((line) => (
        <p key={line} className="wf-drawer__line">{line}</p>
      ))}
      {info.exclusions && <p className="wf-drawer__left">{info.exclusions}</p>}
      {error && <Notice tone="error">{error}</Notice>}
      {info.heading && <h4 className="wf-drawer__heading">{info.heading}</h4>}
      {rows !== null && rows.length > 0 && (
        <ul className="wf-runs">
          {rows.map((r, i) => (
            <li key={i} className="wf-run">
              {r.href ? <Link to={r.href} className="wf-run__name" dir="auto">{r.name}</Link> : <span className="wf-run__name" dir="auto">{r.name}</span>}
              <span className="wf-run__text">{r.text}</span>
              {r.when && <span className="wf-run__when">{r.when}</span>}
            </li>
          ))}
        </ul>
      )}
      {rows !== null && rows.length === 0 && !loading && !error && <p className="wf-drawer__line muted">{WORDS.nobodyHere}</p>}
      {loading && <Spinner />}
      {more && !loading && <Button variant="secondary" small onClick={onMore}>{WORDS.loadMore}</Button>}
      {editHref && <Link to={editHref} className="btn btn--secondary btn--small wf-drawer__edit">{WORDS.editStep}</Link>}
    </div>
  );
}

/**
 * Who is at a box: the runs the API lists for the node's query, 50 a page, newest first. A right panel on a wide screen
 * and FD-20's Sheet on a narrow one. It reloads when the node's count changes, and keeps its pages while it does not.
 */
export function NodeDrawer({ workflowKey, nodeId, info, stamp, admin, narrow, onClose }: {
  workflowKey: string;
  nodeId: string;
  info: DrawerInfo;
  /** changes when the people at the node may have changed (model.ts nodeStamp) */
  stamp: string;
  admin: boolean;
  narrow: boolean;
  onClose: () => void;
}) {
  const query = nodeQuery(nodeId);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(query !== null);
  const [error, setError] = useState<string | null>(null);
  // A response for a node or a stamp that is no longer the current one is dropped.
  const current = useRef(0);

  const load = async (before?: string): Promise<void> => {
    if (!query) return;
    const id = ++current.current;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchRuns(workflowKey, { ...query, ...(before ? { before } : {}) });
      if (id !== current.current) return;
      setRuns((cur) => (before ? [...cur, ...page.runs] : page.runs));
      setNext(page.next);
    } catch (err) {
      if (id === current.current) setError(errorMessage(err));
    } finally {
      if (id === current.current) setLoading(false);
    }
  };
  useEffect(() => {
    setRuns([]);
    setNext(null);
    void load();
    return () => {
      current.current += 1;
    };
    // The node's query is a function of nodeId; a new stamp reloads the first page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflowKey, nodeId, stamp]);

  const now = serverNow();
  const step = nodeId.startsWith('step:') ? nodeId.slice('step:'.length) : null;
  const editHref = admin && step ? `${workflowPath(workflowKey)}?tab=settings&step=${encodeURIComponent(step)}` : null;
  const body = (
    <DrawerBody
      info={info}
      rows={query ? runs.map((r) => runLine(r, now)) : null}
      loading={loading}
      error={error}
      more={next !== null}
      onMore={() => next && void load(next)}
      editHref={editHref}
    />
  );
  if (narrow) {
    return (
      <Sheet open title={info.title} onClose={onClose}>
        {body}
      </Sheet>
    );
  }
  return (
    <aside className="wf-drawer" aria-label={info.title}>
      <div className="wf-drawer__head">
        <h3 className="wf-drawer__title" dir="auto">{info.title}</h3>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </div>
      {body}
    </aside>
  );
}
