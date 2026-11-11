import type { PlaygroundChannel, PlaygroundMessage } from '@contracts';
import { ListTree } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { PRACTICE_NAME } from '../../app/brand';
import { clockTime } from '../../lib/format';
import { Tag } from '../../ui';

/** Under an assistant message: it was never sent, and its turn's trace. */
function ReplyMeta({ m, selected, onTrace }: { m: PlaygroundMessage; selected: boolean; onTrace: (turnId: number) => void }) {
  return (
    <div className="pg-msg__meta">
      <Tag tone="muted">Not sent</Tag>
      <span className="pg-msg__time">{clockTime(m.at)}</span>
      {m.turn_id !== null && (
        <button type="button" className="pg-trace-btn" aria-pressed={selected} onClick={() => onTrace(m.turn_id as number)}>
          <ListTree size={13} aria-hidden />
          Trace
        </button>
      )}
    </div>
  );
}

function Message({ channel, m, selected, onTrace }: { channel: PlaygroundChannel; m: PlaygroundMessage; selected: boolean; onTrace: (turnId: number) => void }) {
  const side = m.direction === 'in' ? 'in' : 'out';
  const meta = m.direction === 'out' ? <ReplyMeta m={m} selected={selected} onTrace={onTrace} /> : null;
  if (channel === 'voice') {
    return (
      <div className={`pg-line pg-line--${side}`}>
        <span className="pg-line__who">{m.direction === 'in' ? 'Caller' : 'Assistant'}</span>
        <p className="pg-line__text" dir="auto">
          {m.body}
        </p>
        {meta}
      </div>
    );
  }
  if (channel === 'email') {
    return (
      <article className={`pg-mail pg-mail--${side}`}>
        <header className="pg-mail__head">
          <strong>{m.direction === 'in' ? 'You, as the patient' : PRACTICE_NAME}</strong>
          {m.direction === 'in' && <span className="pg-msg__time">{clockTime(m.at)}</span>}
        </header>
        <p className="pg-mail__body" dir="auto">
          {m.body}
        </p>
        {meta}
      </article>
    );
  }
  return (
    <div className={`pg-bubble pg-bubble--${side}`}>
      <p className="pg-bubble__text" dir="auto">
        {m.body}
      </p>
      {meta}
    </div>
  );
}

/**
 * The thread, styled by channel: phone bubbles for SMS and WhatsApp, message cards for email, the chat widget for
 * website chat, and a transcript with Caller and Assistant for a call. Every would-be reply says it was not sent.
 */
export function Conversation({ channel, messages, typing, selectedTurn, onTrace }: {
  channel: PlaygroundChannel;
  messages: PlaygroundMessage[];
  typing: boolean;
  selectedTurn: number | null;
  onTrace: (turnId: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  // The newest message stays in view inside the pane; the page itself does not move.
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, typing]);

  return (
    <div className={`pg-thread pg-thread--${channel}`} ref={box}>
      {channel === 'webchat' && <div className="pg-widget__head">{PRACTICE_NAME} · Chat with us</div>}
      {channel === 'voice' && <div className="pg-call__head">Call transcript</div>}
      <div className="pg-thread__list" aria-live="polite">
        {messages.length === 0 && !typing && <p className="pg-thread__empty">Write as the patient, or pick an opener below.</p>}
        {messages.map((m) => (
          <Message key={m.id} channel={channel} m={m} selected={m.turn_id !== null && m.turn_id === selectedTurn} onTrace={onTrace} />
        ))}
        {typing && (
          <div className="pg-typing" role="status" aria-label="The assistant is answering">
            <span />
            <span />
            <span />
          </div>
        )}
      </div>
    </div>
  );
}
