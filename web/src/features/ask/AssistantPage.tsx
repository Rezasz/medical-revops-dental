import { useSession } from '../../app/session';
import { Conversation } from './Conversation';
import { ASK_EYEBROW, greetingText } from './model';
import { useAsk } from './useAsk';
import './ask.css';

/** /assistant: the phone's way in (the desktop has ⌘K). It reads and answers; FD-60 adds the proposals that act. */
export function AssistantPage() {
  const { me } = useSession();
  const ask = useAsk();
  const name = me?.name ?? '';
  return (
    <div className="ask-page">
      <header className="ask-page__head">
        <p className="ask-eyebrow">{ASK_EYEBROW}</p>
        <h1 className="ask-page__title">
          AI Assis<span className="ask-page__accent">tant</span>
        </h1>
      </header>
      <Conversation ask={ask} greeting={greetingText(name)} />
    </div>
  );
}
