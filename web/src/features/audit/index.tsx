import { AUDIT_ACTIONS, type AuditAction, type AuditDetail } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { fullTime } from '../../lib/format';
import { Button, Card, Empty, Notice, Select, Spinner } from '../../ui';
import { actionLabel, AUDIT_ACTION_LABELS } from './labels';
import { createAuditPager, INITIAL_AUDIT_VIEW, type AuditFilter, type FetchAuditPage } from './pager';
import './audit.css';

const FILTER_OPTIONS: { value: AuditFilter; label: string }[] = [
  { value: '', label: 'All actions' },
  ...(Object.keys(AUDIT_ACTIONS) as AuditAction[]).map((a) => ({ value: a, label: AUDIT_ACTION_LABELS[a] })),
];

function detailText(detail: AuditDetail): string {
  return Object.entries(detail)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(' · ');
}

const fetchAuditPage: FetchAuditPage = (action, before) =>
  api('GET /api/audit', { query: { action: action || undefined, before: before === null ? undefined : String(before) } });

/** The admin's read-only view of the audit log: newest first, filtered by action, older pages on demand. */
export function AuditLogPage() {
  const [view, setView] = useState(INITIAL_AUDIT_VIEW);
  const pager = useMemo(() => createAuditPager(fetchAuditPage, setView), []);
  const { filter, entries, nextBefore, loadingOlder, error } = view;

  useEffect(() => {
    void pager.select('');
  }, [pager]);

  return (
    <div className="stack audit">
      <Select label="Action" value={filter} onChange={(f) => void pager.select(f)} options={FILTER_OPTIONS} />
      {error && <Notice tone="error">{error}</Notice>}
      {!entries && !error && <Spinner />}
      {entries && entries.length === 0 && <Empty>No audit entries{filter ? ' for this action' : ''} yet.</Empty>}
      {entries && entries.length > 0 && (
        <Card className="audit__card">
          <div className="audit__scroll">
            <table className="audit__table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Who</th>
                  <th scope="col">Action</th>
                  <th scope="col">Target</th>
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id}>
                    <td className="audit__time">{fullTime(e.at)}</td>
                    <td>{e.actor_name ?? 'Anonymous'}</td>
                    <td>{actionLabel(e.action)}</td>
                    <td className="audit__mono">{e.target_kind ? `${e.target_kind} #${e.target_id ?? ''}` : '–'}</td>
                    <td className="audit__mono">{detailText(e.detail) || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {nextBefore !== null && (
        <Button variant="secondary" busy={loadingOlder} onClick={() => void pager.older()}>
          Load older
        </Button>
      )}
    </div>
  );
}
