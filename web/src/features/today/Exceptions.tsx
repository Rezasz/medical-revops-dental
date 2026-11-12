import type { TodayResponse } from '@contracts';
import { useState } from 'react';
import { Link } from '../../app/router';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, Empty, Notice } from '../../ui';
import { ConfirmPop } from './ConfirmPop';
import { checkTone, EXCEPTIONS_PATH, exceptionRow, exceptionsMore, type ExceptionRowModel } from './model';

type Clock = { serverNow: number; elapsedMs: number; open: boolean };

/** One row's action: the one click (after its confirm sentence, when it has one) or Open. */
function RowAction({ id, action, busy, onRun }: { id: number; action: ExceptionRowModel['action']; busy: boolean; onRun: (name: string) => void }) {
  const [asking, setAsking] = useState(false);
  if (action.kind === 'open') {
    return (
      <Link to={`/inbox/${id}`} className="btn btn--secondary btn--small">
        Open
      </Link>
    );
  }
  const press = () => (action.confirm ? setAsking(true) : onRun(action.name));
  return (
    <span className="today-exception__one">
      <Button small variant="secondary" busy={busy} disabled={asking} onClick={press}>
        {action.label}
      </Button>
      {asking && action.confirm && (
        <ConfirmPop
          text={action.confirm}
          action={action.label}
          busy={busy}
          onConfirm={() => {
            setAsking(false);
            onRun(action.name);
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </span>
  );
}

/** Exceptions from the practice system: FD-54's open items, soonest promise first. A one click posts the action and refreshes Today. */
export function Exceptions({ exceptions, clock, onChanged }: { exceptions: TodayResponse['exceptions']; clock: Clock; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const more = exceptionsMore(exceptions);

  const run = async (id: number, name: string) => {
    setBusy(id);
    setError(null);
    try {
      const res = await api('POST /api/exceptions/:id/actions/:name', { params: { id: String(id), name }, body: {} });
      if (!res.ok) setError(res.message);
      await onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      className="today-card today-exceptions"
      title={
        <div className="today-card__head">
          <h2>Exceptions from the practice system</h2>
          <p className="muted small">Insurance is checked 72 hours before each visit. Only failures land here.</p>
        </div>
      }
      action={
        more && (
          <Link to={EXCEPTIONS_PATH} className="today-card__more">
            {more}
          </Link>
        )
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      {exceptions.items.length === 0 ? (
        <Empty>No exceptions right now.</Empty>
      ) : (
        <ul className="today-list">
          {exceptions.items.map((e) => {
            const row = exceptionRow(e, clock);
            return (
              <li key={e.conversation_id} className="today-exception">
                <span className="today-exception__text">
                  <span className="today-exception__top">
                    {row.new && <span className="today-dot" role="img" aria-label="New since the office closed" />}
                    <Link to={`/inbox/${e.conversation_id}`} className="today-exception__who" dir="auto">
                      {row.who}
                    </Link>
                    <span className={`today-check today-check--${checkTone(e.check)}`}>{row.chip}</span>
                  </span>
                  <span className="today-exception__line muted small" dir="auto">
                    {row.line}
                  </span>
                </span>
                {row.promise && <span className={`today-chip today-chip--${row.promise.tone}`}>{row.promise.text}</span>}
                <RowAction id={e.conversation_id} action={row.action} busy={busy === e.conversation_id} onRun={(name) => void run(e.conversation_id, name)} />
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
