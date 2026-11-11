import type { Channel, TimelineEntry } from '@contracts';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { Button, Notice } from '../../ui';
import { approveFailure, createRefKeeper, decisionNotice, replyLength, replyLimit, sendOnce } from './model';

/** What a draft row can do: absent for a reader who only reads (the owner), and in a static render. */
export interface DraftContext {
  conversationId: number;
  channel: Channel | null;
  /** the entry an approval recorded, to show at once */
  onEntry: (entry: TimelineEntry) => void;
  /** the thread is out of date (the draft was settled elsewhere, or its approval was already decided) */
  onRefresh: () => void;
  /** a send went out or a draft was settled: the list's order and preview changed */
  onSent: () => void;
}

const STATE_TEXT = { pending: 'awaiting approval', sent: 'Sent', discarded: 'Discarded' } as const;

/** The draft's message id, from its entry id ('m:41'). */
function messageIdOf(entry: TimelineEntry): string | null {
  const m = /^m:(\d+)$/.exec(entry.id);
  return m ? m[1]! : null;
}

/**
 * The assistant's draft in the thread. A pending one offers "Approve and send", "Edit" and "Discard" to staff; a settled
 * one shows only its state. An approval is a send with a `client_ref` (FD-25's rule): kept while it got no answer.
 */
export function DraftCard({ entry, who, time, context, media }: {
  entry: TimelineEntry;
  who: string;
  time: string;
  /** absent: the draft is shown, never acted on */
  context?: DraftContext | undefined;
  /** the draft's attachments, as the timeline draws them */
  media?: ReactNode;
}) {
  const state = entry.draft_state ?? 'pending';
  const pending = state === 'pending';
  const body = entry.body ?? '';
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(body);
  const [busy, setBusy] = useState<'approve' | 'discard' | null>(null);
  const [notice, setNotice] = useState<{ tone: 'warn' | 'error'; text: string } | null>(null);
  // Each card its own keeper: one approval attempt per draft.
  const refs = useMemo(() => createRefKeeper(), []);
  const editId = useId();
  const messageId = messageIdOf(entry);
  const actionable = pending && context !== undefined && messageId !== null;

  const limit = context?.channel ? replyLimit(context.channel) : 4096;
  const length = replyLength(text);
  const over = length > limit;
  const blank = text.trim() === '';

  /** A draft settled elsewhere (409), or an approval already decided under this key (400 on client_ref): read again. */
  const stale = (err: unknown) => err instanceof ApiError && ((err.status === 409 && err.code === 'draft_settled') || (err.status === 400 && err.message === 'invalid: client_ref'));

  const approve = async (edited: string | null) => {
    if (!context || !messageId || busy) return;
    const words = edited ?? body;
    setBusy('approve');
    setNotice(null);
    try {
      const res = await sendOnce(refs, { body: words, subject: null }, (client_ref) =>
        api('POST /api/inbox/:id/drafts/:messageId/approve', {
          params: { id: String(context.conversationId), messageId },
          body: edited === null ? { client_ref } : { body: edited, client_ref },
        }),
      );
      if (res.entry) context.onEntry(res.entry);
      const problem = decisionNotice(res.decision);
      if (problem) setNotice({ tone: problem.tone === 'danger' ? 'error' : 'warn', text: problem.text });
      else setEditing(false);
      context.onRefresh();
      context.onSent();
    } catch (err) {
      const failure = approveFailure(err);
      if (failure.refresh) context.onRefresh();
      if (failure.notice !== null) setNotice({ tone: 'error', text: failure.notice });
    } finally {
      setBusy(null);
    }
  };

  const discard = async () => {
    if (!context || !messageId || busy) return;
    setBusy('discard');
    setNotice(null);
    try {
      await api('POST /api/inbox/:id/drafts/:messageId/discard', { params: { id: String(context.conversationId), messageId } });
      context.onRefresh();
      context.onSent();
    } catch (err) {
      if (stale(err)) context.onRefresh();
      else setNotice({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`ib-draft ${pending ? 'ib-draft--pending' : ''}`}>
      <div className="ib-card-head">
        DRAFT · {who} · {STATE_TEXT[state]}
        {time ? ` · ${time}` : ''}
      </div>
      {editing && actionable ? (
        <>
          <label htmlFor={editId} className="sr-only">
            Edit the draft
          </label>
          <textarea id={editId} className="textarea ib-draft__edit" rows={4} value={text} onChange={(e) => setText(e.target.value)} dir="auto" />
          {length >= limit * 0.9 && (
            <span className={`ib-counter ${over ? 'ib-counter--over' : ''}`}>
              {length} / {limit}
            </span>
          )}
        </>
      ) : (
        <span className="ib-words" dir="auto">
          {body}
        </span>
      )}
      {media}
      {notice && pending && <Notice tone={notice.tone}>{notice.text}</Notice>}
      {actionable && (
        <div className="btn-row ib-draft__actions">
          {editing ? (
            <>
              <Button small busy={busy === 'approve'} disabled={blank || over || busy !== null} onClick={() => void approve(text.trim())}>
                Send edited
              </Button>
              <Button
                small
                variant="secondary"
                disabled={busy !== null}
                onClick={() => {
                  setEditing(false);
                  setText(body);
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button small busy={busy === 'approve'} disabled={busy !== null} onClick={() => void approve(null)}>
                Approve and send
              </Button>
              <Button small variant="secondary" disabled={busy !== null} onClick={() => setEditing(true)}>
                Edit
              </Button>
              <Button small variant="ghost" busy={busy === 'discard'} disabled={busy !== null} onClick={() => void discard()}>
                Discard
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
