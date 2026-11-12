import { ASK_QUESTION_MAX, ASK_SUGGESTIONS } from '@contracts';
import { ArrowUp, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type Ref } from 'react';
import { Notice } from '../../ui';
import { Answer } from './Answer';
import { ASK_EYEBROW, scrollTarget } from './model';
import type { AskState } from './useAsk';

/** The eyebrow and "AI Assistant" over a conversation: the Assistant page's head and the docked panel's (with a close button). */
export function AssistantHead({ level = 1, onClose }: { level?: 1 | 2; onClose?: () => void }) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <header className={onClose ? 'ask-page__head ask-head--closable' : 'ask-page__head'}>
      <p className="ask-eyebrow">{ASK_EYEBROW}</p>
      <Heading className="ask-page__title">
        AI Assis<span className="ask-page__accent">tant</span>
      </Heading>
      {onClose && (
        <button type="button" className="ask-head__close" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      )}
    </header>
  );
}

/** The messages, the shimmer while an ask is out, and an error. Shared by the Assistant page and the palette. */
export function Thread({ ask, greeting, onNavigate }: { ask: AskState; greeting?: string; onNavigate?: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLDivElement>(null);
  // A new answer opens at its top, where its cards lead; a question, the shimmer or an error goes to the end.
  useEffect(() => {
    const target = scrollTarget(ask.messages, ask.reading, ask.error);
    if (target === 'answer') latest.current?.scrollIntoView?.({ block: 'start' });
    else end.current?.scrollIntoView?.({ block: 'end' });
  }, [ask.messages.length, ask.reading, ask.error]);
  const lastAnswerId = [...ask.messages].reverse().find((m) => m.role === 'assistant' && m.answer)?.id;
  return (
    <div className="ask-thread" aria-live="polite">
      {greeting && <div className="ask-bubble ask-bubble--bot">{greeting}</div>}
      {ask.messages.map((m) =>
        m.role === 'user' ? (
          <div key={m.id} className="ask-bubble ask-bubble--me">
            {m.text}
          </div>
        ) : m.answer ? (
          <div key={m.id} ref={m.id === lastAnswerId ? latest : undefined} className="ask-bubble ask-bubble--bot ask-bubble--wide">
            <Answer answer={m.answer} onNavigate={onNavigate} />
          </div>
        ) : null,
      )}
      {ask.reading && (
        <div className="ask-bubble ask-bubble--bot ask-shimmer" role="status">
          {ask.reading}
        </div>
      )}
      {ask.error && <Notice tone="error">{ask.error}</Notice>}
      <div ref={end} />
    </div>
  );
}

/** A thread with its chips and input: the Assistant page's body and the docked panel's. */
export function Conversation({ ask, greeting, onNavigate, inputRef }: { ask: AskState; greeting?: string; onNavigate?: () => void; inputRef?: Ref<HTMLInputElement> }) {
  const [draft, setDraft] = useState('');
  const busy = ask.reading !== null;

  const submit = (e?: FormEvent): void => {
    e?.preventDefault();
    const q = draft.trim();
    if (q === '' || busy) return;
    setDraft('');
    void ask.send(q);
  };

  return (
    <div className="ask-convo">
      <Thread ask={ask} greeting={greeting} onNavigate={onNavigate} />
      <div className="ask-chips" role="group" aria-label="Suggestions">
        {ASK_SUGGESTIONS.map((s) => (
          <button key={s.label} type="button" className="ask-chip" disabled={busy} onClick={() => void ask.send(s.question)}>
            {s.label}
          </button>
        ))}
      </div>
      <form className="ask-input" onSubmit={submit}>
        <input
          ref={inputRef}
          className="ask-input__field"
          value={draft}
          maxLength={ASK_QUESTION_MAX}
          placeholder="Ask about today, a patient or a workflow…"
          aria-label="Ask the assistant"
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="ask-input__send" aria-label="Send" disabled={busy || draft.trim() === ''}>
          <ArrowUp size={18} />
        </button>
      </form>
    </div>
  );
}
