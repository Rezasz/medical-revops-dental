import type { ChatTrigger, SitePageSummary, SiteTheme } from '@contracts';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { navRoleOf } from '../../../app/nav';
import { useSession } from '../../../app/session';
import { ApiError } from '../../../lib/api';
import { Button, Empty, Notice, Spinner } from '../../../ui';
import { chatStore, useStore, type ChatStore } from '../api-m5a';
import { saveError } from '../m5a';
import { DeleteDialog, TriggerDialog } from './TriggerDialog';
import { TriggerCard } from './TriggerCard';
import '../../workflows/workflows.css';
import './chat.css';

export const useAdmin = (): boolean => {
  const { me } = useSession();
  return me !== null && navRoleOf(me.user) === 'admin';
};

const EMPTY = 'No chat triggers yet. A trigger shows a short message from the assistant after a visitor spends a few seconds on a page.';
const FOOTNOTE = 'Triggers are written by your team and shown by the chat bubble; replies come from the same assistant, under the same rules.';

/** The toggle's call, at once: which trigger is out, and what a refusal said. Shared by the tab and its phone card. */
export function useChatToggle(store: ChatStore): { busyId: number | null; note: string | null; toggle: (t: ChatTrigger, enabled: boolean) => void } {
  const [busyId, setBusyId] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const toggle = (t: ChatTrigger, enabled: boolean): void => {
    setBusyId(t.id);
    setNote(null);
    store.setEnabled(t.id, enabled).then(
      () => setBusyId(null),
      (err: unknown) => {
        setNote(saveError(err instanceof ApiError ? err.code : 'network', '').line);
        setBusyId(null);
      },
    );
  };
  return { busyId, note, toggle };
}

export interface ChatHandlers {
  onNew?: () => void;
  onEdit?: (t: ChatTrigger) => void;
  onToggle?: (t: ChatTrigger, enabled: boolean) => void;
  onDelete?: (t: ChatTrigger) => void;
  busyId?: number | null;
}

/** The triggers as cards in a three-column grid, or the empty state. Staff see each one's status and no buttons. */
export function LiveChatView({ triggers, pages, theme, admin, onNew, onEdit, onToggle, onDelete, busyId = null }: { triggers: ChatTrigger[]; pages: SitePageSummary[]; theme: SiteTheme | null; admin: boolean } & ChatHandlers) {
  return (
    <div className="chat">
      {triggers.length === 0 ? (
        <Empty>
          <p>{EMPTY}</p>
          {admin && (
            <Button onClick={onNew}>
              <Plus size={16} aria-hidden />
              New chat trigger
            </Button>
          )}
        </Empty>
      ) : (
        <ul className="chat-cards">
          {triggers.map((t) => (
            <TriggerCard
              key={t.id}
              trigger={t}
              theme={theme}
              pages={pages}
              admin={admin}
              busy={busyId === t.id}
              onEdit={onEdit ?? (() => undefined)}
              onToggle={onToggle ?? (() => undefined)}
              onDelete={onDelete ?? (() => undefined)}
            />
          ))}
        </ul>
      )}
      <p className="chat-foot muted small">{FOOTNOTE}</p>
    </div>
  );
}

type Open = { kind: 'new' } | { kind: 'edit'; trigger: ChatTrigger } | { kind: 'delete'; trigger: ChatTrigger };

/** The Live chat tab (plan FD-72, spec §6.9): FD-69's triggers over FD-69's routes, with the site's colours from FD-67. */
export function LiveChatTab({ store = chatStore }: { store?: ChatStore }) {
  const admin = useAdmin();
  const { data, failed } = useStore(store);
  const { busyId, note, toggle } = useChatToggle(store);
  const [open, setOpen] = useState<Open | null>(null);

  if (data === null) return failed ? <Notice tone="error">Chat triggers could not load.</Notice> : <Spinner />;
  return (
    <>
      {failed && <Notice tone="warn">Chat triggers could not refresh. Showing the last answer.</Notice>}
      {note && <Notice tone="error">{note}</Notice>}
      <LiveChatView
        triggers={data.triggers}
        pages={data.pages}
        theme={data.theme}
        admin={admin}
        busyId={busyId}
        onNew={() => setOpen({ kind: 'new' })}
        onEdit={(trigger) => setOpen({ kind: 'edit', trigger })}
        onToggle={toggle}
        onDelete={(trigger) => setOpen({ kind: 'delete', trigger })}
      />
      {open !== null && open.kind !== 'delete' && <TriggerDialog trigger={open.kind === 'edit' ? open.trigger : null} pages={data.pages} store={store} onClose={() => setOpen(null)} />}
      {open?.kind === 'delete' && <DeleteDialog trigger={open.trigger} store={store} onClose={() => setOpen(null)} />}
    </>
  );
}

/** The header's button, for admins: New chat trigger. */
export function ChatActions({ store = chatStore }: { store?: ChatStore }) {
  const admin = useAdmin();
  const { data } = useStore(store);
  const [creating, setCreating] = useState(false);
  if (!admin) return null;
  return (
    <>
      <Button disabled={data === null} onClick={() => setCreating(true)}>
        <Plus size={16} aria-hidden />
        New chat trigger
      </Button>
      {creating && data !== null && <TriggerDialog trigger={null} pages={data.pages} store={store} onClose={() => setCreating(false)} />}
    </>
  );
}
