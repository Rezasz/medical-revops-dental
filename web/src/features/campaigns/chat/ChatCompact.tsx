import type { ChatTrigger } from '@contracts';
import { Notice, Spinner, Toggle } from '../../../ui';
import { StatusChip } from '../../workflows/WorkflowCard';
import { chatStore, useStore, type ChatStore } from '../api-m5a';
import { chatsLine } from '../m5a';
import { useAdmin, useChatToggle } from './LiveChatTab';
import './chat.css';

const EMPTY = 'No chat triggers yet. A trigger shows a short message from the assistant after a visitor spends a few seconds on a page.';
const NARROW_FOOTNOTE = 'Pause or resume here. Create and edit campaigns on a computer, or ask the AI assistant.';

/** One row for each trigger: its name, its chats and bookings this month, and its switch (a status for staff). */
export function ChatCompactView({ triggers, admin, busyId, onToggle }: { triggers: ChatTrigger[]; admin: boolean; busyId: number | null; onToggle: (t: ChatTrigger, enabled: boolean) => void }) {
  if (triggers.length === 0) return <p className="muted">{EMPTY}</p>;
  return (
    <ul className="chat-rows">
      {triggers.map((t) => (
        <li key={t.id} className={`chat-row${t.enabled ? '' : ' chat-row--off'}`}>
          <span className="chat-row__main">
            <span className="chat-row__name" dir="auto">
              {t.name}
            </span>
            <span className="chat-row__line">{chatsLine(t)}</span>
          </span>
          {admin ? (
            <Toggle checked={t.enabled} disabled={busyId === t.id} onChange={(v) => onToggle(t, v)} label={<span className="sr-only">{`${t.name} is ${t.enabled ? 'on' : 'off'}`}</span>} />
          ) : (
            <StatusChip status={t.enabled ? 'on' : 'off'} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** The phone overview card of the Live chat tab. */
export function ChatCompact({ store = chatStore }: { store?: ChatStore }) {
  const admin = useAdmin();
  const { data, failed } = useStore(store);
  const { busyId, note, toggle } = useChatToggle(store);
  if (data === null) return failed ? <Notice tone="error">Chat triggers could not load.</Notice> : <Spinner />;
  return (
    <>
      {note && <Notice tone="error">{note}</Notice>}
      <ChatCompactView triggers={data.triggers} admin={admin} busyId={busyId} onToggle={toggle} />
      <p className="chat-foot muted small">{NARROW_FOOTNOTE}</p>
    </>
  );
}
