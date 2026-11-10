import type { Channel, TimelineEntry } from '@contracts';
import { useMemo, useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { Button, Field, Notice } from '../../ui';
import { createRefKeeper, decisionNotice, replyLength, replyLimit, replyPlaceholder } from './model';

/** The counter appears from this share of the limit. */
const COUNTER_FROM = 0.9;
const SUBJECT_MAX = 300;

/** The Reply tab: a textarea, a subject on email, and Send, which goes through the server's send gate. */
export function Composer({ conversation, onEntry, onSent }: {
  conversation: { id: number; title: string; channel: Channel; patient_id: string | null };
  /** the entry the send recorded, to show at once */
  onEntry: (entry: TimelineEntry) => void;
  /** a send that went out: the list's order and preview changed */
  onSent: () => void;
}) {
  const { id, channel } = conversation;
  const [text, setText] = useState('');
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'warn' | 'error'; text: string } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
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
      const res = await api('POST /api/inbox/:id/reply', {
        params: { id: String(id) },
        body: { body, subject: subjectText, client_ref: refs.refFor(body, subjectText) },
      });
      refs.answered();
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
      // An answer, even a refusal, ends this attempt; no answer at all (the network) keeps its reference for a retry.
      if (err instanceof ApiError) refs.answered();
      setNotice({ tone: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ib-composer">
      <div className="ib-compose-tabs" role="tablist" aria-label="Compose">
        <button type="button" role="tab" aria-selected className="ib-compose-tab" id="ib-compose-reply" aria-controls="ib-compose-panel">
          Reply
        </button>
      </div>
      <div id="ib-compose-panel" role="tabpanel" aria-labelledby="ib-compose-reply" className="ib-compose-panel">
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
      </div>
    </div>
  );
}
