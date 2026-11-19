import type { Policy } from '@contracts';
import { Link } from '../../app/router';
import { Card, Empty, Notice, Spinner, Tag } from '../../ui';
import { loadBoard, useLoad, type Board } from './api';
import { targetText } from './model';

const POLICY_TEXT: Record<Policy, string> = { auto: 'Auto', draft: 'Draft', human: 'Human' };
const POLICY_TONE = { auto: 'teal', draft: 'gold', human: 'navy' } as const;

/** "payment_plans" → "Payment plans": a key that names a missing team's scenario or card has no title to show. */
const readable = (key: string): string => {
  const text = key.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The words of one missing-team warning. */
export function missingText(m: Board['missing'][number]): string {
  const who = [...m.cards.map(readable), ...m.scenarios.map(readable)].join(', ');
  return `${who} hand to “${m.team_key}”, but there is no such team. Add it under Teams.`;
}

function Column({ team }: { team: Board['teams'][number] }) {
  return (
    <Card className="is-col" title={<h3>{team.name}</h3>}>
      <p className="muted small is-col__facts">
        <span>{team.members === 1 ? '1 member' : `${team.members} members`}</span>
        <span>First reply {targetText(team.first_reply)}</span>
      </p>
      <h4 className="is-col__label">From scenarios</h4>
      {team.scenarios.length === 0 ? (
        <p className="muted small">None</p>
      ) : (
        <ul className="is-chips">
          {team.scenarios.map((s) => (
            <li key={s.key}>
              <Link to={`/assistant/scenarios/${encodeURIComponent(s.key)}`} className={`is-chip ${s.enabled ? '' : 'is-chip--off'}`} title={s.enabled ? undefined : 'Switched off'}>
                <span>{s.title}</span>
                <Tag tone={s.enabled ? POLICY_TONE[s.policy] : 'muted'}>{POLICY_TEXT[s.policy]}</Tag>
                {!s.enabled && <span className="sr-only">Switched off</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <h4 className="is-col__label">From guardrails</h4>
      {team.cards.length === 0 ? (
        <p className="muted small">None</p>
      ) : (
        <ul className="is-chips">
          {team.cards.map((c) => (
            <li key={c.id}>
              <span className="is-chip is-chip--static">
                <span>{c.title}</span>
                {c.priority === 'urgent' && <Tag tone="attention">urgent</Tag>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The board's content, given its data. */
export function BoardView({ board }: { board: Board }) {
  return (
    <div className="stack">
      {board.missing.map((m) => (
        <Notice key={m.team_key} tone="error">
          {missingText(m)}
        </Notice>
      ))}
      {board.teams.length === 0 ? (
        <Empty>No teams yet.</Empty>
      ) : (
        <div className="is-board">
          {board.teams.map((t) => (
            <Column key={t.key} team={t} />
          ))}
        </div>
      )}
      <p className="muted small">A scenario’s team is set in its editor. Guardrail teams are fixed.</p>
    </div>
  );
}

/** Who handles what. `version` changes when a team is added, renamed or removed, and the board is read again. */
export function WhoHandlesWhat({ version }: { version: number }) {
  const board = useLoad(loadBoard, [version]);
  return (
    <>
      {board.error && <Notice tone="error">{board.error}</Notice>}
      {!board.data && !board.error && <Spinner />}
      {board.data && <BoardView board={board.data} />}
    </>
  );
}
