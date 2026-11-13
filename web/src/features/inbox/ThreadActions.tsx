import type { InboxApi, InboxItem, Priority } from '@contracts';
import { ChevronLeft, EyeOff, MoreHorizontal, PanelRight } from 'lucide-react';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { serverNow } from '../../lib/clock';
import { Button, Notice, Sheet, Spinner } from '../../ui';
import { socialErrorText } from '../social/model';
import { DialogFooter, DialogLayout } from '../workflows/SwitchDialog';
import { PAUSE_PRESETS, RESOLVE_BLOCKED, labelChange, snoozeFromPicker, snoozePresets, threadMenu, type MenuItem, type MenuItemId } from './actions-model';
import { isCommentThread, socialThread } from './model';

type Detail = InboxApi['GET /api/inbox/:id']['res']['conversation'];

/** Closes a popover on Escape or a press outside `box`. */
export function useDismiss(box: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (box.current && e.target instanceof Node && !box.current.contains(e.target)) close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [box, open]);
}

/** What an action's refusal reads as; a resolve refused for a pending draft says what to do first. */
export function actionErrorText(err: unknown): string {
  if (err instanceof ApiError && err.code === 'pending_draft') return RESOLVE_BLOCKED;
  return errorMessage(err);
}

export type ConversationActions = ReturnType<typeof useConversationActions>;

/**
 * Every change to a conversation. Each answers with the new `InboxItem`, which `onItem` puts in the header and the list
 * at once. One runs at a time; its refusal is `error`.
 */
export function useConversationActions(id: number, onItem: (item: InboxItem) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const params = { id: String(id) };

  const run = async (key: string, call: () => Promise<{ item: InboxItem }>): Promise<boolean> => {
    setBusy(key);
    setError(null);
    try {
      const { item } = await call();
      onItem(item);
      return true;
    } catch (err) {
      setError(actionErrorText(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  return {
    busy,
    error,
    clearError: () => setError(null),
    /** Shows a reason in the same line as a refusal, so it is read out where the others are. */
    say: (text: string) => setError(text),
    assign: (staffId: number | null) => run('assign', () => api('POST /api/inbox/:id/assign', { params, body: { staff_id: staffId } })),
    team: (key: string | null) => run('team', () => api('POST /api/inbox/:id/team', { params, body: { team_key: key } })),
    labels: (change: { add?: string[]; remove?: string[] }) => run('labels', () => api('POST /api/inbox/:id/labels', { params, body: change })),
    priority: (priority: Priority) => run('priority', () => api('POST /api/inbox/:id/priority', { params, body: { priority } })),
    status: (status: 'open' | 'resolved' | 'snoozed', snoozedUntil?: string) =>
      run(status, () => api('POST /api/inbox/:id/status', { params, body: { status, ...(snoozedUntil ? { snoozed_until: snoozedUntil } : {}) } })),
    assistant: (mode: 'on' | 'paused' | 'off', minutes?: number) =>
      run('assistant', () => api('POST /api/inbox/:id/assistant', { params, body: { mode, ...(minutes !== undefined ? { minutes } : {}) } })),
  };
}

/** The menu for a conversation, from what the thread holds. */
export function menuFor(c: Detail, pendingDraft: boolean, meId: number): MenuItem[] {
  return threadMenu({ kind: c.kind, status: c.status, assistant: c.assistant, pendingDraft, assigneeId: c.assignee?.id ?? null, meId });
}

const PRIORITIES: { value: Priority; label: string }[] = [
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low' },
];

type View = 'main' | 'assign_to' | 'team' | 'labels' | 'priority' | 'snooze';

type Lists = {
  assignees?: InboxApi['GET /api/inbox/assignees']['res']['staff'];
  teams?: { key: string; name: string }[];
  labels?: { key: string; name: string }[];
};

/** "Resolve" (or "Reopen") from the menu's own item, so its reason for waiting is the menu's. */
export function ResolveButton({ item, actions, small }: { item: MenuItem | undefined; actions: ConversationActions; small?: boolean }) {
  if (!item) return null;
  const reopen = item.id === 'reopen';
  return (
    <Button
      small={small}
      variant={reopen ? 'secondary' : 'primary'}
      busy={actions.busy === (reopen ? 'open' : 'resolved')}
      aria-disabled={item.disabled ? true : undefined}
      title={item.disabled}
      onClick={() => {
        // A Resolve that has to wait still answers a press, with the reason (a disabled button would say nothing).
        if (item.disabled) return actions.say(item.disabled);
        void actions.status(reopen ? 'open' : 'resolved');
      }}
    >
      {item.label}
    </Button>
  );
}

/**
 * **Hide comment** (FD-77) on a public comment's thread, for a named staff member: it asks first, then hides the
 * top-level comment on its network (`POST /api/social/threads/:id/hide`). Hiding cannot be undone from the app; the
 * thread's note "Hidden on {network}" says it was done. A refusal shows where the thread's other refusals do.
 */
function HideComment({ conversation: c, actions, onHidden }: { conversation: Detail; actions: ConversationActions; onHidden?: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const network = socialThread(c)?.where.replace(/ comment$/, '') ?? 'the network';
  if (done) return null;
  const hide = async (): Promise<void> => {
    setBusy(true);
    actions.clearError();
    try {
      await api('POST /api/social/threads/:id/hide', { params: { id: String(c.id) } });
      setDone(true);
      onHidden?.();
    } catch (err) {
      console.warn('hide comment failed', err instanceof ApiError ? err.code : 'error');
      if (err instanceof ApiError && err.code === 'already_hidden') {
        setDone(true);
        onHidden?.();
      }
      actions.say(err instanceof ApiError && err.code === 'already_hidden' ? 'This comment is already hidden.' : socialErrorText(err));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <>
      <Button small variant="secondary" onClick={() => setAsking(true)}>
        <EyeOff size={14} aria-hidden />
        <span className="ib-hide-narrow">Hide comment</span>
        <span className="ib-show-narrow">Hide</span>
      </Button>
      {asking && (
        <Sheet open title="Hide this comment?" onClose={() => setAsking(false)}>
          <DialogLayout footer={<DialogFooter onCancel={() => setAsking(false)} confirm={{ label: 'Hide comment', variant: 'danger', busy, onClick: () => void hide() }} />}>
            <p>The comment is hidden on {network}, so people visiting the post no longer see it. It can&rsquo;t be shown again from here.</p>
          </DialogLayout>
        </Sheet>
      )}
    </>
  );
}

/**
 * The thread header's actions: Show record, Hide comment on a public comment's thread, Resolve or Reopen, and the "…"
 * menu. The owner gets Show record only.
 */
export function ThreadActions({ conversation: c, pendingDraft, meId, readOnly, actions, recordOpen, onToggleRecord, onHidden }: {
  conversation: Detail;
  pendingDraft: boolean;
  meId: number | null;
  readOnly: boolean;
  actions: ConversationActions;
  recordOpen: boolean;
  onToggleRecord: () => void;
  /** a comment was hidden: the thread reads again, for its note */
  onHidden?: () => void;
}) {
  const items = readOnly || meId === null ? [] : menuFor(c, pendingDraft, meId);
  const resolve = items.find((i) => i.id === 'resolve' || i.id === 'reopen');
  return (
    <div className="ib-thread__actions">
      <Button small variant="secondary" aria-pressed={recordOpen} onClick={onToggleRecord}>
        <PanelRight size={14} aria-hidden />
        <span className="ib-hide-narrow">{recordOpen ? 'Hide record' : 'Show record'}</span>
        <span className="ib-show-narrow">Record</span>
      </Button>
      {!readOnly && meId !== null && isCommentThread(c) && <HideComment conversation={c} actions={actions} onHidden={onHidden} />}
      {!readOnly && <ResolveButton item={resolve} actions={actions} small />}
      {!readOnly && meId !== null && <ThreadMenu conversation={c} items={items.filter((i) => i !== resolve)} meId={meId} actions={actions} />}
    </div>
  );
}

/** The "…" menu: a popover with a main list and one page per choice that needs one. */
function ThreadMenu({ conversation: c, items, meId, actions }: { conversation: Detail; items: MenuItem[]; meId: number; actions: ConversationActions }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>('main');
  const [lists, setLists] = useState<Lists>({});
  const [listError, setListError] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const held = c.labels.map((l) => l.key);

  // Labels apply when their page or the menu closes, as one add/remove call.
  const applyLabels = () => {
    if (view !== 'labels') return;
    const change = labelChange(held, checked);
    if (change) void actions.labels(change);
  };
  const close = () => {
    applyLabels();
    setOpen(false);
    setView('main');
  };
  useDismiss(box, open, close);

  const load = <K extends keyof Lists>(key: K, fetch: () => Promise<NonNullable<Lists[K]>>) => {
    if (lists[key]) return;
    setListError(null);
    fetch().then(
      (value) => setLists((prev) => ({ ...prev, [key]: value })),
      (err: unknown) => setListError(errorMessage(err)),
    );
  };

  const go = (next: View) => {
    if (next === 'assign_to') load('assignees', async () => (await api('GET /api/inbox/assignees')).staff);
    if (next === 'team') load('teams', async () => (await api('GET /api/teams')).teams.map((t) => ({ key: t.key, name: t.name })));
    if (next === 'labels') {
      load('labels', async () => (await api('GET /api/labels')).labels.map((l) => ({ key: l.key, name: l.name })));
      setChecked(held);
    }
    setView(next);
  };

  /** Runs an action and closes the menu when it went through. */
  const act = (fn: () => Promise<boolean>) => {
    void fn().then((ok) => {
      if (ok) {
        setOpen(false);
        setView('main');
      }
    });
  };

  const choose = (id: MenuItemId) => {
    switch (id) {
      case 'assign_me':
        return act(() => actions.assign(meId));
      case 'unassign':
        return act(() => actions.assign(null));
      case 'unsnooze':
        return act(() => actions.status('open'));
      case 'pause_60':
        return act(() => actions.assistant('paused', PAUSE_PRESETS[0]!.minutes));
      case 'pause_240':
        return act(() => actions.assistant('paused', PAUSE_PRESETS[1]!.minutes));
      case 'assistant_off':
        return act(() => actions.assistant('off'));
      case 'assistant_on':
        return act(() => actions.assistant('on'));
      case 'resolve':
        return act(() => actions.status('resolved'));
      case 'reopen':
        return act(() => actions.status('open'));
      case 'assign_to':
      case 'team':
      case 'labels':
      case 'priority':
      case 'snooze':
        return go(id);
    }
  };

  const back = () => {
    applyLabels();
    setView('main');
  };

  return (
    <div className="ib-menu-anchor" ref={box}>
      <button
        type="button"
        className="icon-btn ib-menu-btn"
        aria-label="More actions"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <MoreHorizontal size={18} aria-hidden />
      </button>
      {open && (
        <div className="ib-menu" id={menuId}>
          {view === 'main' ? (
            <MainList items={items} onChoose={choose} />
          ) : (
            <>
              <button type="button" className="ib-menu__back" onClick={back}>
                <ChevronLeft size={16} aria-hidden /> {VIEW_TITLES[view]}
              </button>
              {listError && <Notice tone="error">{listError}</Notice>}
              {view === 'assign_to' && (
                <Choices
                  list={lists.assignees?.map((s) => ({ key: String(s.id), label: s.title ? `${s.name} · ${s.title}` : s.name, current: s.id === c.assignee?.id }))}
                  onPick={(key) => act(() => actions.assign(Number(key)))}
                />
              )}
              {view === 'team' && (
                <Choices
                  list={lists.teams && [...lists.teams.map((t) => ({ key: t.key, label: t.name, current: t.key === c.team?.key })), { key: '', label: 'None', current: c.team === null }]}
                  onPick={(key) => act(() => actions.team(key === '' ? null : key))}
                />
              )}
              {view === 'priority' && (
                <Choices list={PRIORITIES.map((p) => ({ key: p.value, label: p.label, current: p.value === c.priority }))} onPick={(key) => act(() => actions.priority(key as Priority))} />
              )}
              {view === 'labels' &&
                (lists.labels ? (
                  lists.labels.length === 0 ? (
                    <p className="ib-menu__note">No labels yet. An admin adds them in Setup.</p>
                  ) : (
                    <fieldset className="ib-menu__checks">
                      <legend className="sr-only">Labels</legend>
                      {lists.labels.map((l) => (
                        <label key={l.key} className="ib-menu__check">
                          <input
                            type="checkbox"
                            checked={checked.includes(l.key)}
                            onChange={(e) => setChecked((prev) => (e.target.checked ? [...prev, l.key] : prev.filter((k) => k !== l.key)))}
                          />
                          <span dir="auto">{l.name}</span>
                        </label>
                      ))}
                    </fieldset>
                  )
                ) : (
                  !listError && <Spinner />
                ))}
              {view === 'snooze' && <SnoozePage onSnooze={(until) => act(() => actions.status('snoozed', until))} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const VIEW_TITLES: Record<Exclude<View, 'main'>, string> = { assign_to: 'Assign to', team: 'Team', labels: 'Labels', priority: 'Priority', snooze: 'Snooze' };

const ASSISTANT_ITEMS: readonly MenuItemId[] = ['pause_60', 'pause_240', 'assistant_off', 'assistant_on'];

function MainList({ items, onChoose }: { items: MenuItem[]; onChoose: (id: MenuItemId) => void }) {
  const general = items.filter((i) => !ASSISTANT_ITEMS.includes(i.id));
  const assistant = items.filter((i) => ASSISTANT_ITEMS.includes(i.id));
  const row = (i: MenuItem) => (
    <li key={i.id}>
      <button type="button" className="ib-menu__item" disabled={i.disabled !== undefined} onClick={() => onChoose(i.id)}>
        <span>{i.label}</span>
        {i.disabled && <span className="ib-menu__why">{i.disabled}</span>}
      </button>
    </li>
  );
  return (
    <>
      <ul className="ib-menu__list">{general.map(row)}</ul>
      {assistant.length > 0 && (
        <>
          <p className="ib-menu__group">Assistant</p>
          <ul className="ib-menu__list">{assistant.map(row)}</ul>
        </>
      )}
    </>
  );
}

function Choices({ list, onPick }: { list: { key: string; label: string; current: boolean }[] | undefined; onPick: (key: string) => void }) {
  if (!list) return <Spinner />;
  if (list.length === 0) return <p className="ib-menu__note">Nobody to choose.</p>;
  return (
    <ul className="ib-menu__list">
      {list.map((o) => (
        <li key={o.key}>
          <button type="button" className="ib-menu__item" aria-current={o.current ? 'true' : undefined} onClick={() => onPick(o.key)}>
            <span dir="auto">{o.label}</span>
            {o.current && <span className="ib-menu__why">Current</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The presets, and "Pick a time…": a practice-time date and time that must be in the future. */
function SnoozePage({ onSnooze }: { onSnooze: (until: string) => void }) {
  const [now] = useState(() => serverNow());
  const [picking, setPicking] = useState(false);
  const [date, setDate] = useState('');
  const [time, setTime] = useState('08:00');
  const [problem, setProblem] = useState<string | null>(null);
  const dateId = useId();
  const timeId = useId();
  return (
    <>
      <ul className="ib-menu__list">
        {snoozePresets(now).map((p) => (
          <li key={p.label}>
            <button type="button" className="ib-menu__item" onClick={() => onSnooze(p.until)}>
              <span>{p.label}</span>
            </button>
          </li>
        ))}
        <li>
          <button type="button" className="ib-menu__item" aria-expanded={picking} onClick={() => setPicking((v) => !v)}>
            <span>Pick a time…</span>
          </button>
        </li>
      </ul>
      {picking && (
        <form
          className="ib-menu__pick"
          onSubmit={(e) => {
            e.preventDefault();
            const until = snoozeFromPicker(date, time);
            if (!until) return setProblem('Pick a time in the future.');
            setProblem(null);
            onSnooze(until);
          }}
        >
          <label htmlFor={dateId} className="field__label">
            Date (practice time)
          </label>
          <input id={dateId} className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          <label htmlFor={timeId} className="field__label">
            Time
          </label>
          <input id={timeId} className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
          {problem && <span className="field__error">{problem}</span>}
          <Button small type="submit">
            Snooze
          </Button>
        </form>
      )}
    </>
  );
}
