import type { ExceptionActionInfo, ExceptionView } from '@contracts';
import { Check, Clock, Minus, X, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { serverNow } from '../../lib/clock';
import { ApiError } from '../../lib/api';
import { Button, Notice, Spinner, Tag } from '../../ui';
import { ActionDialog, useStore } from './ActionForm';
import { act, exceptionCalls, type ExceptionCalls } from './api';
import { createStore, doneLine, orderedActions, orderedChecklist, lineIcon, pressPlan, promiseOf, reloads, visitLine, type IconName, type Store } from './model';
import './exceptions.css';

const LOAD_FAILED = "Couldn't load this item.";

export interface CardUi {
  view: ExceptionView | null;
  /** words for a read that failed; never the server's own */
  loadError: string | null;
  /** a refusal's message */
  notice: string | null;
  /** an action waiting on a confirm step or a form */
  pending: { action: ExceptionActionInfo; mode: 'confirm' | 'form' } | null;
  busy: boolean;
}

export interface CardDriver {
  store: Store<CardUi>;
  load(): Promise<void>;
  /** a click on an action by name */
  press(name: string): Promise<void>;
  confirmPending(): Promise<void>;
  cancel(): void;
  /** a form's real run succeeded */
  done(view: ExceptionView): void;
  /** a refusal said the card is out of date: read the item again */
  stale(code: string): Promise<void>;
}

/**
 * What a click on an action does, with no React in it: an action with no fields and no confirm sentence runs at once; one
 * with a sentence asks first; one with fields opens its form. The answer's view replaces the card's; a refusal shows its
 * message and `busy` or `state` read the item again. The console gets codes only.
 */
export function createCardDriver(o: { id: number; calls?: ExceptionCalls; initial?: ExceptionView | null }): CardDriver {
  const { id } = o;
  const calls = o.calls ?? exceptionCalls;
  const store = createStore<CardUi>({ view: o.initial ?? null, loadError: null, notice: null, pending: null, busy: false });

  const reload = async (): Promise<void> => {
    try {
      const view = await calls.get(id);
      const { pending } = store.get();
      store.set({ view, pending: pending && view.actions.some((a) => a.name === pending.action.name) ? pending : null });
    } catch (err) {
      console.warn('exception load failed', err instanceof ApiError ? err.code : 'network');
    }
  };

  const run = async (action: ExceptionActionInfo): Promise<void> => {
    store.set({ busy: true, notice: null });
    const answer = await act(calls, id, action.name, {});
    if (answer.ok) {
      store.set({ view: answer.result.view, pending: null, notice: null, busy: false });
      return;
    }
    store.set({ notice: answer.message, busy: false });
    if (reloads(answer.code)) await reload();
  };

  return {
    store,
    async load() {
      try {
        store.set({ view: await calls.get(id), loadError: null });
      } catch (err) {
        console.warn('exception load failed', err instanceof ApiError ? err.code : 'network');
        store.set({ loadError: LOAD_FAILED });
      }
    },
    async press(name) {
      const { view, busy } = store.get();
      const action = view && !view.resolved ? view.actions.find((a) => a.name === name) : undefined;
      if (busy || !action) return;
      const plan = pressPlan(action);
      if (plan === 'run') return run(action);
      store.set({ pending: { action, mode: plan }, notice: null });
    },
    async confirmPending() {
      const { pending, busy } = store.get();
      if (busy || pending?.mode !== 'confirm') return;
      return run(pending.action);
    },
    cancel: () => store.set({ pending: null }),
    done: (view) => store.set({ view, pending: null, notice: null }),
    stale: () => reload(),
  };
}

const ICONS: Record<IconName, LucideIcon> = { check: Check, cross: X, clock: Clock, dash: Minus };

/** The card as it is drawn from a driver's state. Every value in the view is text. */
export function ExceptionCardView({ ui, driver, now, calls }: { ui: CardUi; driver: CardDriver; now: Date; calls?: ExceptionCalls }) {
  const { view, pending } = ui;
  if (!view) {
    return <div className="ex-card">{ui.loadError ? <Notice tone="error">{ui.loadError}</Notice> : <Spinner />}</div>;
  }
  const promise = promiseOf(view.promise, now);
  const done = doneLine(view);
  const visit = visitLine(view);
  const actions = view.resolved ? [] : orderedActions(view.actions);
  return (
    <div className="ex-card">
      <header className="ex-head">
        <div className="ex-head__top">
          <span className="ex-chip">
            <span aria-hidden>●</span> {view.check_label}
          </span>
          {promise && <Tag tone={promise.tone === 'danger' ? 'attention' : 'muted'}>{promise.text}</Tag>}
        </div>
        {view.reason && <h3 className="ex-head__reason" dir="auto">{view.reason}</h3>}
        <p className="ex-head__sub">
          {view.patient_name &&
            (view.patient_id ? (
              <Link to={`/patients/${encodeURIComponent(view.patient_id)}`} className="ex-head__patient" dir="auto">{view.patient_name}</Link>
            ) : (
              <span dir="auto">{view.patient_name}</span>
            ))}
          {visit && <span>{visit}</span>}
        </p>
      </header>
      {done && <Notice tone="ok">{done}</Notice>}
      <h4 className="section-label">Checklist</h4>
      <ul className="ex-lines">
        {orderedChecklist(view.checklist).map((l) => {
          const icon = lineIcon(l.state);
          const Icon = ICONS[icon.icon];
          return (
            <li key={l.id} className={`ex-line ex-line--${icon.tone}`}>
              <span className="ex-line__icon" aria-hidden>
                <Icon size={16} strokeWidth={2.6} />
              </span>
              <span className="sr-only">{icon.label}</span>
              <span className="ex-line__text">
                <span className="ex-line__label" dir="auto">{l.label}</span>
                {l.detail && <span className="ex-line__detail" dir="auto">{l.detail}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {view.facts.length > 0 && (
        <dl className="panel-list">
          {view.facts.map((f, i) => (
            <div key={i} className="panel-row">
              <dt dir="auto">{f.label}</dt>
              <dd dir="auto">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {actions.length > 0 && (
        <div className="ex-actions">
          {actions.map((a) => (
            <Button key={a.name} variant={a.primary ? 'primary' : 'secondary'} disabled={ui.busy} onClick={() => void driver.press(a.name)}>
              {a.label}
            </Button>
          ))}
        </div>
      )}
      {pending?.mode === 'confirm' && (
        <div className="ex-confirm" role="group" aria-label={pending.action.label}>
          <p className="ex-confirm__text" dir="auto">{pending.action.confirm}</p>
          <div className="ex-confirm__buttons">
            <Button busy={ui.busy} onClick={() => void driver.confirmPending()}>
              Confirm
            </Button>
            <Button variant="secondary" disabled={ui.busy} onClick={driver.cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {ui.notice && <Notice tone="error">{ui.notice}</Notice>}
      {pending?.mode === 'form' && (
        <ActionDialog key={pending.action.name} id={view.conversation_id} action={pending.action} {...(calls ? { calls } : {})} onDone={driver.done} onStale={(code) => void driver.stale(code)} onClose={driver.cancel} />
      )}
    </div>
  );
}

/** An exception item's card in the inbox: the check's checklist, facts and actions, read from the item's id alone. */
export function ExceptionCard({ id, calls }: { id: number; calls?: ExceptionCalls }) {
  const [driver] = useState(() => createCardDriver({ id, ...(calls ? { calls } : {}) }));
  const ui = useStore(driver.store);
  useEffect(() => {
    void driver.load();
  }, [driver]);
  return <ExceptionCardView ui={ui} driver={driver} now={serverNow()} {...(calls ? { calls } : {})} />;
}

