import type { InboxApi, InboxItem, TimelineEntry } from '@contracts';
import { ChevronLeft } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from '../../app/router';
import { ApiError, api } from '../../lib/api';
import { RECORD_PANE_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { usePolling } from '../../lib/usePolling';
import { Button, Empty, Notice, Spinner, Tag } from '../../ui';
import { ThreadComposer } from './Composer';
import { mergeEntries, promiseChip, socialThread, threadSubtitle, withEarlier } from './model';
import { RecordPanel } from './RecordPanel';
import { ThreadActions, useConversationActions } from './ThreadActions';
import { Timeline } from './Timeline';

const POLL_MS = 5000;

type Detail = InboxApi['GET /api/inbox/:id']['res']['conversation'];
type Loaded = { conversation: Detail; entries: TimelineEntry[]; before: string | null } | { missing: true };

/**
 * One thread: the newest page first, "Load earlier" for the rest, and a re-read of the newest page every 5 s that is
 * merged in by entry id. The component is keyed by the conversation, so nothing of another thread is ever on screen.
 */
function useThread(id: string) {
  const loaded = useRef<Loaded | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierError, setEarlierError] = useState<string | null>(null);
  const poll = usePolling<Loaded | null>(
    async () => {
      try {
        const res = await api('GET /api/inbox/:id', { params: { id }, query: {} });
        const now = loaded.current;
        // The reader may have loaded earlier pages since this read began: merge into what is there now.
        if (now && 'entries' in now) return { conversation: res.conversation, entries: mergeEntries(now.entries, res.timeline), before: now.before };
        return { conversation: res.conversation, entries: res.timeline, before: res.next_before };
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { missing: true as const };
        throw err;
      }
    },
    [id],
    POLL_MS,
  );
  loaded.current = poll.data;
  const data = poll.data;
  const ready = data && 'entries' in data ? data : null;

  const loadEarlier = () => {
    if (!ready || ready.before === null || loadingEarlier) return;
    setLoadingEarlier(true);
    setEarlierError(null);
    api('GET /api/inbox/:id', { params: { id }, query: { before: ready.before } }).then(
      (res) => {
        poll.set((prev) => (prev && 'entries' in prev ? { ...prev, ...withEarlier(prev, res) } : prev));
        setLoadingEarlier(false);
      },
      (err: unknown) => {
        setLoadingEarlier(false);
        setEarlierError(err instanceof ApiError ? err.code.replace(/_/g, ' ') : 'Earlier messages could not be loaded.');
      },
    );
  };

  /** Shows an entry the reader's own send recorded, before the next read brings it. */
  const addEntry = (entry: TimelineEntry) => {
    poll.set((prev) => (prev && 'entries' in prev ? { ...prev, entries: mergeEntries(prev.entries, [entry]) } : prev));
  };

  /** An action's answer: the header shows the new item at once. */
  const applyItem = (item: InboxItem) => {
    poll.set((prev) => (prev && 'entries' in prev ? { ...prev, conversation: { ...prev.conversation, ...item } } : prev));
  };

  return {
    missing: data !== null && 'missing' in data,
    ready,
    error: poll.error,
    refresh: poll.refresh,
    loadingEarlier,
    earlierError,
    loadEarlier,
    addEntry,
    applyItem,
  };
}

/**
 * The thread's header with its actions, the timeline and the composer (or the reason there is none), and the record
 * panel: a pane beside the thread from 1280px, whose being open the browser remembers, else a sheet opened on demand.
 */
export function Thread({ id, backTo, split, readOnly, meId, now, onChanged, recordPane, onRecordPane }: {
  id: string;
  /** the list, with its query */
  backTo: string;
  split: boolean;
  readOnly: boolean;
  /** the signed-in staff member; null for the owner */
  meId: number | null;
  now: Date;
  /** the conversation changed (a reply went out, an action answered): the list reloads */
  onChanged: () => void;
  /** the record pane is open (from 1280px) */
  recordPane: boolean;
  onRecordPane: (open: boolean) => void;
}) {
  const thread = useThread(id);
  const [pin, setPin] = useState(0);
  const wide = useMediaQuery(RECORD_PANE_QUERY);
  const [sheet, setSheet] = useState(false);
  const actions = useConversationActions(Number(id), (item) => {
    thread.applyItem(item);
    onChanged();
  });

  if (thread.missing) {
    return (
      <section className="ib-thread">
        <Empty>
          <p>This conversation doesn&apos;t exist.</p>
          <Link to={backTo} className="btn btn--secondary">
            Back to conversations
          </Link>
        </Empty>
      </section>
    );
  }
  if (!thread.ready) {
    return (
      <section className="ib-thread">
        {!split && <BackBar to={backTo} />}
        {thread.error ? (
          <Notice tone="error">
            <span>{thread.error}</span>{' '}
            <Button small variant="secondary" onClick={() => void thread.refresh()}>
              Retry
            </Button>
          </Notice>
        ) : (
          <Spinner />
        )}
      </section>
    );
  }

  const { conversation: c, entries, before } = thread.ready;
  const promise = promiseChip(c.promise, now);
  const pendingDraft = entries.some((e) => e.type === 'draft' && e.draft_state === 'pending');
  const recordOpen = wide ? recordPane : sheet;
  const relinked = () => {
    void thread.refresh();
    onChanged();
  };
  const addEntry = (entry: TimelineEntry) => {
    thread.addEntry(entry);
    setPin((n) => n + 1);
  };
  const record = recordOpen && (
    <RecordPanel
      conversation={c}
      // The thread's first entry is its creation once nothing earlier is left to load.
      createdAt={before === null ? (entries[0]?.at ?? null) : null}
      readOnly={readOnly}
      meId={meId}
      pendingDraft={pendingDraft}
      wide={wide}
      actions={actions}
      onClose={() => (wide ? onRecordPane(false) : setSheet(false))}
      onRelinked={relinked}
    />
  );
  return (
    <>
      <section className="ib-thread" aria-label={`Conversation with ${c.title}`}>
        <header className="ib-thread__head">
          {!split && (
            <Link to={backTo} className="ib-back" aria-label="Back to conversations">
              <ChevronLeft size={22} aria-hidden />
            </Link>
          )}
          <div className="ib-thread__who">
            <h2 dir="auto">{c.title}</h2>
            <p className="small muted">{threadSubtitle(c)}</p>
          </div>
          <div className="tags ib-thread__tags">
            {c.priority === 'urgent' && <Tag tone="attention">Urgent</Tag>}
            {c.priority === 'high' && <Tag tone="orange">High</Tag>}
            {promise && <Tag tone={promise.tone === 'danger' ? 'attention' : 'muted'}>{promise.text}</Tag>}
          </div>
          <ThreadActions
            conversation={c}
            pendingDraft={pendingDraft}
            meId={meId}
            readOnly={readOnly}
            actions={actions}
            recordOpen={recordOpen}
            onToggleRecord={() => (wide ? onRecordPane(!recordPane) : setSheet((v) => !v))}
            onHidden={relinked}
          />
        </header>
        {actions.error && <Notice tone="error">{actions.error}</Notice>}

        {thread.error && (
          <Notice tone="warn">
            <span>Could not refresh this conversation.</span>
          </Notice>
        )}
        {thread.earlierError && (
          <Notice tone="error">
            <span>{thread.earlierError}</span>
          </Notice>
        )}
        <Timeline
          entries={entries}
          // A social thread's author names its messages, not the whole "{author} · Instagram comment" title (FD-77).
          title={socialThread(c)?.who ?? c.title}
          now={now}
          hasEarlier={before !== null}
          loadingEarlier={thread.loadingEarlier}
          onLoadEarlier={thread.loadEarlier}
          pin={pin}
          {...(readOnly ? {} : { draft: { conversationId: c.id, channel: c.channel, onEntry: addEntry, onRefresh: () => void thread.refresh(), onSent: onChanged } })}
        />

        <ThreadComposer
          conversation={c}
          readOnly={readOnly}
          onEntry={addEntry}
          onSent={onChanged}
          onItem={(item) => {
            thread.applyItem(item);
            void thread.refresh();
            onChanged();
          }}
        />
      </section>
      {record}
    </>
  );
}

function BackBar({ to }: { to: string }) {
  return (
    <div className="ib-thread__head">
      <Link to={to} className="ib-back" aria-label="Back to conversations">
        <ChevronLeft size={22} aria-hidden />
      </Link>
    </div>
  );
}
