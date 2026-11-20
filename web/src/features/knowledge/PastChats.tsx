import { PAST_CHAT_ANSWER_MAX, PAST_CHAT_QUESTION_MAX, type PastChatAnswer } from '@contracts';
import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { ApiError, errorMessage } from '../../lib/api';
import { Button, Field, Notice } from '../../ui';
import { approvePastChat, dismissPastChat, fetchPastChats, scanPastChats } from './api';
import { pastChatProblem, scanLine } from './model';

type Lists = { suggested: PastChatAnswer[]; approved: PastChatAnswer[]; ready: boolean; doc_id: number | null };

const problemOf = (err: unknown): string => (err instanceof ApiError ? (pastChatProblem(err.code) ?? errorMessage(err)) : errorMessage(err));

/** One answer: read, or edited and approved. A suggestion opens editable; an approved answer opens on Edit. */
function AnswerCard({ a, onApprove, onDismiss }: { a: PastChatAnswer; onApprove: (qa: { question: string; answer: string }) => Promise<void>; onDismiss: () => Promise<void> }) {
  const [editing, setEditing] = useState(a.state === 'suggested');
  const [question, setQuestion] = useState(a.question);
  const [answer, setAnswer] = useState(a.answer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  const approved = a.state === 'approved';
  return (
    <li className="kn-past__item">
      {editing ? (
        <>
          <Field label="Question" value={question} onChange={setQuestion} maxLength={PAST_CHAT_QUESTION_MAX} dir="auto" />
          <Field label="Answer" value={answer} onChange={setAnswer} multiline rows={3} maxLength={PAST_CHAT_ANSWER_MAX} dir="auto" />
        </>
      ) : (
        <>
          <p className="kn-past__q" dir="auto">
            {a.question}
          </p>
          <p className="kn-past__a" dir="auto">
            {a.answer}
          </p>
        </>
      )}
      <Link to={`/inbox/${a.conversation_id}`} className="small">
        See the chat it came from
      </Link>
      {error && <Notice tone="error">Not saved: {error}</Notice>}
      <div className="kn-past__actions">
        {editing ? (
          <Button small busy={busy} disabled={question.trim() === '' || answer.trim() === ''} onClick={() => void act(() => onApprove({ question, answer }))}>
            {approved ? 'Save' : 'Approve'}
          </Button>
        ) : (
          <Button small variant="ghost" onClick={() => setEditing(true)} aria-label={`Edit the answer to: ${a.question}`}>
            Edit
          </Button>
        )}
        <Button
          small
          variant="ghost"
          disabled={busy}
          onClick={() => {
            if (approved && !window.confirm('Take this answer out of the assistant’s knowledge?')) return;
            void act(onDismiss);
          }}
        >
          {approved ? 'Remove' : 'Dismiss'}
        </Button>
      </div>
    </li>
  );
}

/**
 * FD-171, admins only: answers staff already gave in chats, rewritten by the model as general questions and answers
 * with nothing about the patient. None reaches the assistant until an admin approves it; the approved ones make one
 * document, "Answers from past chats".
 */
export function PastChats() {
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<string | null>(null);

  const load = async () => {
    try {
      setLists(await fetchPastChats());
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  useEffect(() => {
    void load();
  }, []);

  /** A decision, then the lists as the server now has them; a refusal is thrown to the card, which says why. */
  const decide = async (fn: () => Promise<unknown>) => {
    await fn();
    await load();
  };

  const scan = async () => {
    setScanning(true);
    setError(null);
    setFound(null);
    try {
      setFound(scanLine(await scanPastChats()));
      await load();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'scan_running' ? 'Another read of past chats is running. Try again in a minute.' : errorMessage(err));
    } finally {
      setScanning(false);
    }
  };

  return (
    <section className="kn-past card" aria-labelledby="kn-past-title">
      <div className="kn-past__head">
        <div>
          <h2 id="kn-past-title" className="kn-try__title">
            From past chats
          </h2>
          <p className="small muted">
            Questions your team already answered in conversations, rewritten without anything about the patient. Nothing reaches the assistant until you approve it.
          </p>
        </div>
        <Button busy={scanning} disabled={lists !== null && !lists.ready} onClick={() => void scan()}>
          Read past chats
        </Button>
      </div>
      {lists && !lists.ready && <Notice tone="info">Set up an AI model under Integrations to read past chats.</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {found && <p className="small">{found}</p>}
      {lists && lists.suggested.length > 0 && (
        <>
          <h3 className="kn-past__sub">To review</h3>
          <ul className="kn-past__list">
            {lists.suggested.map((a) => (
              <AnswerCard key={a.id} a={a} onApprove={(qa) => decide(() => approvePastChat(a.id, qa))} onDismiss={() => decide(() => dismissPastChat(a.id))} />
            ))}
          </ul>
        </>
      )}
      {lists && lists.approved.length > 0 && (
        <>
          <h3 className="kn-past__sub">
            In the assistant’s knowledge
            {lists.doc_id !== null && (
              <>
                {' · '}
                <Link to={`/assistant/knowledge/${lists.doc_id}`}>Answers from past chats</Link>
              </>
            )}
          </h3>
          <ul className="kn-past__list">
            {lists.approved.map((a) => (
              <AnswerCard key={`${a.id}-${a.decided_at ?? ''}`} a={a} onApprove={(qa) => decide(() => approvePastChat(a.id, qa))} onDismiss={() => decide(() => dismissPastChat(a.id))} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
