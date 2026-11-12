import type { ExceptionLive, ExceptionSummary, PatternLive, WorkflowDetail } from '@contracts';
import { X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { serverNow } from '../../lib/clock';
import { errorMessage } from '../../lib/api';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Sheet } from '../../ui';
import { DRAWER_QUERY } from '../workflows/LiveDiagram';
import { FlowSvg } from '../workflows/diagram/FlowDiagram';
import { WORDS } from '../workflows/model';
import { DrawerBody } from '../workflows/NodeDrawer';
import { useStore } from './ActionForm';
import { exceptionCalls, type ExceptionCalls } from './api';
import { buildExceptionFlow, exceptionDiagramLabel, exceptionDrawerInfo, exceptionNodeQuery, exceptionStamp } from './exceptionFlow';
import { createStore, exceptionRow, type Store } from './model';
import './exceptions.css';

export interface DrawerUi {
  rows: ExceptionSummary[];
  /** the cursor to the page after these; null on the last */
  next: string | null;
  loading: boolean;
  error: string | null;
}

export interface DrawerDriver {
  store: Store<DrawerUi>;
  /** the first page (replacing the rows) or, with a cursor, the page after them */
  load(before?: string): Promise<void>;
  /** the drawer closed: an answer still on its way is dropped */
  dispose(): void;
}

/** The drawer's list with no React in it: the open items of one check, a page at a time; an answer for a load that is no longer the latest is dropped. */
export function createDrawerDriver(o: { calls?: ExceptionCalls; query: { check: string; state: 'open' } }): DrawerDriver {
  const calls = o.calls ?? exceptionCalls;
  const store = createStore<DrawerUi>({ rows: [], next: null, loading: false, error: null });
  let current = 0;
  return {
    store,
    async load(before) {
      const id = ++current;
      store.set({ loading: true, error: null });
      try {
        const page = await calls.list({ ...o.query, ...(before !== undefined ? { before } : {}) });
        if (id !== current) return;
        store.set({ rows: before !== undefined ? [...store.get().rows, ...page.items] : page.items, next: page.next });
      } catch (err) {
        if (id === current) store.set({ error: errorMessage(err) });
      } finally {
        if (id === current) store.set({ loading: false });
      }
    },
    dispose() {
      current += 1;
    },
  };
}

/** Who is in the queue: the check's open items, newest first, 50 a page. A right panel on a wide screen and FD-20's Sheet on a narrow one. It reloads when the queue's counts change. */
function ExceptionDrawer({ query, info, stamp, narrow, onClose, calls }: {
  query: { check: string; state: 'open' };
  info: NonNullable<ReturnType<typeof exceptionDrawerInfo>>;
  stamp: string;
  narrow: boolean;
  onClose: () => void;
  calls?: ExceptionCalls;
}) {
  const [driver] = useState(() => createDrawerDriver({ query, ...(calls ? { calls } : {}) }));
  const ui = useStore(driver.store);
  useEffect(() => {
    void driver.load();
    return () => driver.dispose();
    // A new stamp reloads the first page; the node's query is fixed for this drawer's life.
  }, [driver, stamp]);
  const now = serverNow();
  const body = (
    <DrawerBody
      info={info}
      rows={ui.rows.map((r) => exceptionRow(r, now))}
      loading={ui.loading}
      error={ui.error}
      more={ui.next !== null}
      onMore={() => ui.next !== null && void driver.load(ui.next)}
      editHref={null}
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

function Drawn({ workflow, live }: { workflow: WorkflowDetail; live: ExceptionLive | null }) {
  const wide = useMediaQuery(DRAWER_QUERY);
  const check = workflow.key;
  const flow = useMemo(() => buildExceptionFlow(check, workflow, live), [check, workflow, live]);
  const [picked, setPicked] = useState<string | null>(null);
  // A box that has gone from the picture (a line the check no longer has) closes its drawer.
  const selected = picked && flow.nodes.some((n) => n.id === picked) ? picked : null;
  const info = selected ? exceptionDrawerInfo(selected, workflow, live) : null;
  const query = selected ? exceptionNodeQuery(check, selected) : null;
  const open = selected !== null && info !== null && query !== null;
  return (
    <div className={`wf-diagram${open && wide ? ' wf-diagram--open' : ''}`}>
      <div className="wf-diagram__svg">
        <FlowSvg flow={flow} label={exceptionDiagramLabel(workflow, live)} hint={WORDS.diagramHint} selected={selected} onSelect={(id) => setPicked((cur) => (cur === id ? null : id))} />
      </div>
      {open && <ExceptionDrawer key={selected} query={query} info={info} stamp={exceptionStamp(live)} narrow={!wide} onClose={() => setPicked(null)} />}
    </div>
  );
}

/** An exception workflow's live diagram: when it runs, what it gathers, its checklist, the fork to the queue, with the live counts on every box and a drawer for the open items. */
export function ExceptionDiagram({ workflow, live }: { workflow: WorkflowDetail; live: PatternLive | null }) {
  if (workflow.pattern !== 'exception') return null;
  return <Drawn workflow={workflow} live={live?.pattern === 'exception' ? live.exception : null} />;
}
