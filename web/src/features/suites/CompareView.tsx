import type { CompareView as CompareViewData, TestResultView } from '@contracts';
import { Check, ChevronDown, ChevronRight, X } from 'lucide-react';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { api } from '../../lib/api';
import { serverNowMs } from '../../lib/clock';
import { usePolling } from '../../lib/usePolling';
import { Button, Notice, Tag } from '../../ui';
import { header, phase, polls, rows, type Cell, type Header, type Side, type SideFigures } from './compare-model';
import { errorText, failureText, type Names } from './model';
import './compare.css';

const POLL_MS = 3_000;
const IDLE_MS = 60_000;

const RESULT_TAGS: Record<TestResultView['outcome'], { label: string; tone: 'green' | 'red' | 'orange' | 'muted' }> = {
  passed: { label: 'Passed', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
  error: { label: 'Error', tone: 'orange' },
  skipped: { label: 'Skipped', tone: 'muted' },
};

const percent = (r: number | null): string => (r === null ? '—' : `${Math.round(r * 100)}%`);
const ms = (n: number | null): string => (n === null ? '—' : `${Math.round(n).toLocaleString('en-US')} ms`);
const count = (n: number | null): string => (n === null ? '—' : n.toLocaleString('en-US'));

/** One figure; the better of the two wears the success tone, and says so for a reader who cannot see colour. */
function Figure({ label, value, better }: { label: string; value: string; better: boolean }) {
  return (
    <div className={`cv-figure ${better ? 'cv-figure--better' : ''}`}>
      <dt>{label}</dt>
      <dd>
        {better && <Check size={14} strokeWidth={2.6} aria-label="Better" />}
        {value}
      </dd>
    </div>
  );
}

function SideHead({ side, model, figures, better, passed }: { side: Side; model: string; figures: SideFigures | null; better: Header['better']; passed: string }) {
  return (
    <section className="cv-side" aria-label={`Model ${side.toUpperCase()}`}>
      <h3 className="cv-side__name">
        <span className="cv-side__letter">{side.toUpperCase()}</span>
        <span className="cv-side__model">{model}</span>
      </h3>
      {figures ? (
        <dl className="cv-figures">
          <Figure label="Pass rate" value={`${percent(figures.passRate)} · ${passed}`} better={better.passRate === side} />
          <Figure label="Median latency" value={ms(figures.medianMs)} better={better.medianMs === side} />
          <Figure label="Tokens" value={count(figures.tokens)} better={better.tokens === side} />
        </dl>
      ) : (
        <p className="small muted">Not run yet.</p>
      )}
    </section>
  );
}

function SideCell({ cell, names, placeholder, side }: { cell: Cell | null; names: Names; placeholder: string; side: Side }) {
  if (!cell) return <span className="muted small">{placeholder}</span>;
  const tag = RESULT_TAGS[cell.result.outcome];
  const lines = cell.result.error_code ? [errorText(cell.result.error_code)] : cell.result.failures.map((f) => failureText(f, names));
  return (
    <div className="cv-cell">
      <div className="cv-cell__top">
        <Tag tone={tag.tone}>{tag.label}</Tag>
        <span className="small muted">
          {ms(cell.latencyMs)} · {count(cell.tokens)} tokens
        </span>
      </div>
      <p className="cv-cell__reply" dir="auto">
        {cell.reply ?? <span className="muted">No reply</span>}
      </p>
      {lines.length > 0 && (
        <ul className="ts-failures small" aria-label={`Model ${side.toUpperCase()} failures`}>
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A comparison, inside the suite view until closed (FD-105): a header per model with its figures, then one row per case
 * with both replies, each row opening to both traces. It polls every 3 s while a run is going or b has yet to start; below
 * 768 px a case stacks A over B. `renderTurns` is the suite view's own turn list, so a trace reads the same here.
 */
export function CompareView({ initial, names, renderTurns, onClose, onSettled }: {
  initial: CompareViewData;
  names: Names;
  renderTurns: (result: TestResultView, caseId: number) => ReactNode;
  onClose: () => void;
  /** a run ended: the suite card's chip is read again */
  onSettled: () => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [pollMs, setPollMs] = useState(POLL_MS);
  const poll = usePolling(() => api('GET /api/tests/comparisons/:id', { params: { id: String(initial.id) } }), [initial.id], pollMs);
  const view = poll.data?.comparison ?? initial;
  const stage = phase(view, serverNowMs());
  const live = polls(stage);
  useEffect(() => setPollMs(live ? POLL_MS : IDLE_MS), [live]);
  useEffect(() => {
    if (!live) onSettled();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  const head = header(view);
  const table = rows(view);
  const bPlaceholder = stage === 'b_not_started' ? 'Not run' : 'Waiting…';
  const passed = (r: CompareViewData['a'] | null) => (r ? `${r.cases_passed}/${r.cases_total}` : '—');

  return (
    <section className="cv" aria-label="Model comparison">
      <div className="cv__top">
        <h3 className="section-label">Comparison {view.id}</h3>
        <Button small variant="ghost" onClick={onClose}>
          <X size={14} aria-hidden />
          Close comparison
        </Button>
      </div>
      {poll.error && <Notice tone="error">{poll.error}</Notice>}
      {stage === 'running_a' && <p className="small muted">Model A is running…</p>}
      {(stage === 'starting_b' || stage === 'running_b') && <p className="small muted">Model B is running…</p>}
      {stage === 'b_not_started' && <Notice tone="warn">Model B did not run. The first run ended before it could hand over, or the suite changed.</Notice>}
      <div className="cv-heads">
        <SideHead side="a" model={view.a.model} figures={head.a} better={head.better} passed={passed(view.a)} />
        <SideHead side="b" model={view.b?.model ?? view.model_b} figures={head.b} better={head.better} passed={passed(view.b)} />
      </div>
      <table className="ts-table cv-table">
        <thead>
          <tr>
            <th scope="col">Case</th>
            <th scope="col">Model A</th>
            <th scope="col">Model B</th>
          </tr>
        </thead>
        <tbody>
          {table.map((row) => {
            const expanded = open === row.caseId;
            return (
              <Fragment key={row.caseId}>
                <tr className={`ts-row cv-row ${expanded ? 'ts-row--open' : ''} ${row.differs && view.b ? 'cv-row--differs' : ''}`}>
                  <td data-label="Case">
                    <button type="button" className="ts-row__toggle" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : row.caseId)}>
                      {expanded ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
                      <span dir="auto">{row.title}</span>
                    </button>
                  </td>
                  <td data-label="Model A">
                    <SideCell cell={row.a} names={names} placeholder="No result" side="a" />
                  </td>
                  <td data-label="Model B">
                    <SideCell cell={row.b} names={names} placeholder={bPlaceholder} side="b" />
                  </td>
                </tr>
                {expanded && (
                  <tr className="ts-row__detail">
                    <td colSpan={3}>
                      <div className="cv-detail">
                        {(['a', 'b'] as const).map((side) => {
                          const result = row[side]?.result ?? null;
                          return (
                            <div key={side} className="cv-detail__side">
                              <h4 className="section-label">Model {side.toUpperCase()}</h4>
                              {result ? renderTurns(result, row.caseId) : <p className="small muted">No result.</p>}
                            </div>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
