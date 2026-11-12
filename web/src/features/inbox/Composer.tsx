import type { Channel, InboxItem, TimelineEntry } from '@contracts';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Button, Field, Notice } from '../../ui';
import { MacroMenu } from './MacroMenu';
import { withReply } from './macro-model';
import { canReply, createRefKeeper, decisionNotice, replyLength, replyLimit, replyPlaceholder, sendOnce } from './model';

/** The counter appears from this share of the limit. */
const COUNTER_FROM = 0.9;
const SUBJECT_MAX = 300;
/** The server's bound on a private note (routes/inbox.ts). */
const NOTE_MAX = 4000;

type Tab = 'reply' | 'note';

/**
 * Where the thread's composer goes: nothing on an operations item for the owner, a read-only line for them on a patient
 * conversation, else the composer (Reply where the channel takes one, and Private note on both kinds).
 */
export function ThreadComposer({ conversation: c, readOnly, onEntry, onSent, onItem }: {
  conversation: { id: number; kind: 'patient' | 'operations'; title: string; channel: Channel | null; patient_id: string | null };
  readOnly: boolean;
  onEntry: (entry: TimelineEntry) => void;
  onSent: () => void;
  /** the conversation as a macro left it: the header and the list card update from it. Optional so a caller that never applies one (the render test) need not pass it. */
  onItem?: (item: InboxItem) => void;
}) {
  if (readOnly) return c.kind === 'operations' ? null : <div className="ib-composer ib-composer--note">Read only. Sign in as a staff member to reply.</div>;
  const reply = canReply(c) && c.channel !== null ? { id: c.id, title: c.title, channel: c.channel, patient_id: c.patient_id } : null;
  return (
    <Composer key={c.id} id={c.id} reply={reply} noReplyHint={c.kind === 'patient' && reply === null} onEntry={onEntry} onSent={onSent} onItem={onItem} />
  );
}

/**
 * The composer: the Reply and Private note tabs. Both panels stay mounted while the other is shown, so words and a
 * send's reference survive a switch.
 */
export function Composer({ id, reply, noReplyHint, onEntry, onSent, onItem }: {
  id: number;
  /** null: no Reply tab (an operations item, or a channel that cannot take a reply) */
  reply: { id: number; title: string; channel: Channel; patient_id: string | null } | null;
  noReplyHint?: boolean;
  /** the entry a send or a note recorded, to show at once */
  onEntry: (entry: TimelineEntry) => void;
  /** a send that went out: the list's order and preview changed */
  onSent: () => void;
  /** a macro was applied: the conversation as it is now */
  onItem?: (item: InboxItem) => void;
}) {
  const tabs: Tab[] = reply ? ['reply', 'note'] : ['note'];
  const [tab, setTab] = useState<Tab>(tabs[0]!);
  // The reply's words live here, so a macro can put its reply in whichever tab is showing; `focusTick` returns the caret to the box.
  const [replyText, setReplyText] = useState('');
  const [focusTick, setFocusTick] = useState(0);
  const base = useId();
  const tabId = (t: Tab) => `${base}-${t}-tab`;
  const panelId = (t: Tab) => `${base}-${t}-panel`;
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = tabs[(tabs.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]!;
    setTab(next);
    document.getElementById(tabId(next))?.focus();
  };
  return (
    <div className={`ib-composer ${tab === 'note' ? 'ib-composer--private' : ''}`}>
      {/* The tablist holds the tabs alone (a tablist's children are tabs); the hint and the Macros button sit beside it. */}
      <div className="ib-compose-head">
        <div className="ib-compose-tabs" role="tablist" aria-label="Compose">
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={tabId(t)}
              aria-selected={tab === t}
              aria-controls={panelId(t)}
              tabIndex={tab === t ? 0 : -1}
              className={`ib-compose-tab ${t === 'note' ? 'ib-compose-tab--note' : ''}`}
              onClick={() => setTab(t)}
              onKeyDown={onKey}
            >
              {t === 'reply' ? 'Reply' : 'Private note'}
            </button>
          ))}
        </div>
        {noReplyHint && <span className="ib-compose-hint small muted">This channel can&apos;t take a reply.</span>}
        <MacroMenu
          conversationId={id}
          onApplied={({ item, reply: filled }) => {
            onItem?.(item);
            // A reply only comes back for a conversation that takes one, so the Reply tab is there to show.
            if (filled !== null && reply) {
              setReplyText((existing) => withReply(existing, filled));
              setTab('reply');
              setFocusTick((n) => n + 1);
            }
          }}
        />
      </div>
      {reply && (
        <div id={panelId('reply')} role="tabpanel" aria-labelledby={tabId('reply')} className="ib-compose-panel" hidden={tab !== 'reply'}>
          <ReplyPanel conversation={reply} text={replyText} setText={setReplyText} focusTick={focusTick} onEntry={onEntry} onSent={onSent} />
        </div>
      )}
      <div id={panelId('note')} role="tabpanel" aria-labelledby={tabId('note')} className="ib-compose-panel" hidden={tab !== 'note'}>
        <NotePanel id={id} onEntry={onEntry} />
      </div>
    </div>
  );
}

/** A private note: staff only, 1–4000 characters; it shows in the thread at once. */
function NotePanel({ id, onEntry }: { id: number; onEntry: (entry: TimelineEntry) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blank = text.trim() === '';
  // The server counts as JavaScript does (UTF-16 units), so the bound here is the same one.
  const over = text.trim().length > NOTE_MAX;

  const add = async () => {
    if (busy || blank || over) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api('POST /api/inbox/:id/notes', { params: { id: String(id) }, body: { body: text.trim() } });
      onEntry(res.entry);
      setText('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <textarea
        className="ib-compose-text ib-compose-text--note"
        aria-label="Private note"
        placeholder="Write a private note — the patient never sees it"
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void add();
          }
        }}
      />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="ib-compose-bar">
        {text.length >= NOTE_MAX * COUNTER_FROM ? (
          <span className={`ib-counter ${over ? 'ib-counter--over' : ''}`}>
            {text.trim().length} / {NOTE_MAX}
          </span>
        ) : (
          <span />
        )}
        <Button busy={busy} disabled={blank || over} onClick={() => void add()}>
          Add note
        </Button>
      </div>
    </>
  );
}

/** The Reply tab: a textarea, a subject on email, and Send, which goes through the server's send gate. */
function ReplyPanel({ conversation, text, setText, focusTick, onEntry, onSent }: {
  conversation: { id: number; title: string; channel: Channel; patient_id: string | null };
  text: string;
  setText: (text: string) => void;
  /** counts up when a macro filled the box: the caret goes back to it */
  focusTick: number;
  onEntry: (entry: TimelineEntry) => void;
  onSent: () => void;
}) {
  const { id, channel } = conversation;
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'warn' | 'error'; text: string } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusTick > 0) field.current?.focus();
  }, [focusTick]);
  // One reference per attempt: kept while a send got no answer, replaced by any answer.
  const refs = useMemo(() => createRefKeeper(), []);

  const limit = replyLimit(channel);
  const length = replyLength(text);
  const over = length > limit;
  const blank = text.trim() === '';

  const send = async () => {
    if (busy || blank || over) return;
    const body = text.trim();
    const subjectText = channel === 'email' && subject.trim() !== '' ? subject.trim() : null;
    setBusy(true);
    setNotice(null);
    try {
      const res = await sendOnce(refs, { body, subject: subjectText }, (client_ref) =>
        api('POST /api/inbox/:id/reply', { params: { id: String(id) }, body: { body, subject: subjectText, client_ref } }),
      );
      if (res.entry) onEntry(res.entry);
      const problem = decisionNotice(res.decision);
      if (problem === null) {
        setText('');
        setSubject('');
        field.current?.focus();
      } else {
        setNotice({ tone: problem.tone === 'danger' ? 'error' : 'warn', text: problem.text });
      }
      onSent();
    } catch (err) {
      // sendOnce kept the reference for a retry unless this was a refusal.
      setNotice({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {channel === 'email' && <Field label="Subject" value={subject} onChange={setSubject} maxLength={SUBJECT_MAX} />}
      <textarea
        ref={field}
        className="ib-compose-text"
        aria-label="Reply"
        placeholder={replyPlaceholder({ title: conversation.title, channel, patient_id: conversation.patient_id })}
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
      <div className="ib-compose-bar">
        {length >= limit * COUNTER_FROM ? (
          <span className={`ib-counter ${over ? 'ib-counter--over' : ''}`}>
            {length} / {limit}
          </span>
        ) : (
          <span />
        )}
        <Button busy={busy} disabled={blank || over} onClick={() => void send()}>
          Send
        </Button>
      </div>
    </>
  );
}
