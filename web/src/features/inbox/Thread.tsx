import type { InboxApi, TimelineEntry } from '@contracts';
import { ChevronLeft } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from '../../app/router';
import { ApiError, api } from '../../lib/api';
import { usePolling } from '../../lib/usePolling';
import { Button, Empty, Notice, Spinner, Tag } from '../../ui';
import { Composer } from './Composer';
import { canReply, mergeEarlier, mergeEntries, promiseChip, threadSubtitle } from './model';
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
        poll.set((prev) => (prev && 'entries' in prev ? { ...prev, entries: mergeEarlier(prev.entries, res.timeline), before: res.next_before } : prev));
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

  return {
    missing: data !== null && 'missing' in data,
    ready,
    error: poll.error,
    refresh: poll.refresh,
    loadingEarlier,
    earlierError,
    loadEarlier,
    addEntry,
  };
}

/** The thread's header, timeline and composer (or the reason there is none). */
export function Thread({ id, backTo, split, readOnly, now, onChanged }: {
  id: string;
  /** the list, with its query */
  backTo: string;
  split: boolean;
  readOnly: boolean;
  now: Date;
  /** the conversation changed (a reply went out): the list reloads */
  onChanged: () => void;
}) {
  const thread = useThread(id);
  const [pin, setPin] = useState(0);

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
  return (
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
          {c.priority === 'urgent' && <Tag tone="red">Urgent</Tag>}
          {c.priority === 'high' && <Tag tone="orange">High</Tag>}
          {promise && <Tag tone={promise.tone === 'danger' ? 'red' : 'muted'}>{promise.text}</Tag>}
        </div>
        {/* FD-26 puts the thread's actions here. */}
        <div className="ib-thread__actions" />
      </header>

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
      <Timeline entries={entries} title={c.title} now={now} hasEarlier={before !== null} loadingEarlier={thread.loadingEarlier} onLoadEarlier={thread.loadEarlier} pin={pin} />

      {c.kind === 'operations' ? null : readOnly ? (
        <div className="ib-composer ib-composer--note">Read only. Sign in as a staff member to reply.</div>
      ) : canReply(c) && c.channel ? (
        <Composer
          key={c.id}
          conversation={{ id: c.id, title: c.title, channel: c.channel, patient_id: c.patient_id }}
          onEntry={(entry) => {
            thread.addEntry(entry);
            setPin((n) => n + 1);
          }}
          onSent={onChanged}
        />
      ) : (
        <div className="ib-composer ib-composer--note">This channel can&apos;t take a reply.</div>
      )}
    </section>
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
