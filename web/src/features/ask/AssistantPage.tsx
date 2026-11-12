import { useSession } from '../../app/session';
import { AssistantHead, Conversation } from './Conversation';
import { greetingText } from './model';
import { useAsk } from './useAsk';
import './ask.css';

/** /assistant: the phone's way in (the desktop has ⌘K). It reads and answers; FD-60 adds the proposals that act. */
export function AssistantPage() {
  const { me } = useSession();
  const ask = useAsk();
  const name = me?.name ?? '';
  return (
    <div className="ask-page">
      <AssistantHead />
      <Conversation ask={ask} greeting={greetingText(name)} />
    </div>
  );
}
