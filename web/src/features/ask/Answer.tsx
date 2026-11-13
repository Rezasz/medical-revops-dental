import type { AskAnswer } from '@contracts';
import { Link } from '../../app/router';
import { FactCards } from './FactCards';
import { answerNotes, toolsLine } from './model';
import { ProposalCard } from './ProposalCard';

/** An answer: the facts as cards first (the server's figures, which tween in), then the model's prose with each cite as a link built from our data, why a part is missing, any change it proposes (FD-60), and what was read. */
export function Answer({ answer, onNavigate }: { answer: AskAnswer; onNavigate?: () => void }) {
  const note = answerNotes(answer);
  const tools = toolsLine(answer);
  return (
    <div className="ask-answer">
      <FactCards cards={answer.cards} onNavigate={onNavigate} />
      {answer.segments.length > 0 && (
        <p className="ask-answer__text">
          {answer.segments.map((s, i) =>
            'text' in s ? (
              <span key={i}>{s.text}</span>
            ) : (
              <Link key={i} to={s.cite.href} className="ask-cite" onClick={onNavigate}>
                {s.cite.label}
              </Link>
            ),
          )}
        </p>
      )}
      {note && <p className="ask-answer__note">{note}</p>}
      {(answer.proposals ?? []).map((p) => (
        <ProposalCard key={p.id} proposal={p} />
      ))}
      {tools && <p className="ask-answer__tools">{tools}</p>}
    </div>
  );
}
