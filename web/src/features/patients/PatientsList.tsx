import type { PatientFilter, PatientListItem, PatientsApi } from '@contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { formatPhone, initials, practiceToday } from '../../lib/format';
import { Button, Empty, Notice, Spinner, Tag } from '../../ui';
import { TextButton } from '../inbox/StartConversation';
import { LABEL_TEXT, TAG_TONES, labelTone, nextVisitText, recallStatus, visibleLabels } from './model';

const PAGE = 50;
type Counts = PatientsApi['GET /api/patients']['res']['counts'];

export interface PatientList {
  items: PatientListItem[];
  /** for the current search, whatever the filter */
  counts: Counts | null;
  /** the first page is on its way */
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  showMore: () => void;
  /** reloads the pages shown, so the rows match what Dentrix now says */
  reload: () => void;
}

const isInvalidCursor = (err: unknown) => err instanceof ApiError && err.code === 'invalid_cursor';
/** Codes only: a list failure never carries a patient's details. */
const failureText = (err: unknown) => (err instanceof ApiError ? `The list could not be loaded (${err.code.replace(/_/g, ' ')}).` : 'The list could not be loaded.');

/**
 * The list for a search and a filter, 50 at a time. A new search or filter starts over, and so does a cursor the
 * server no longer accepts (the patient it pointed at left Dentrix).
 */
export function usePatientList(q: string, filter: PatientFilter): PatientList {
  const [items, setItems] = useState<PatientListItem[]>([]);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Answers to an older request are dropped.
  const generation = useRef(0);
  const pages = useRef(1);
  const search = q.trim();

  const fetchPage = useCallback(
    (cursor?: string) => api('GET /api/patients', { query: { q: search || undefined, filter: filter === 'all' ? undefined : filter, cursor, limit: PAGE } }),
    [search, filter],
  );

  /** The first `count` pages, from the start. */
  const loadPages = useCallback(
    async (count: number, gen: number): Promise<void> => {
      try {
        const all: PatientListItem[] = [];
        let cursor: string | undefined;
        let last: Awaited<ReturnType<typeof fetchPage>> | null = null;
        for (let i = 0; i < count; i++) {
          last = await fetchPage(cursor);
          all.push(...last.patients);
          cursor = last.next_cursor ?? undefined;
          if (!cursor) break;
        }
        if (gen !== generation.current || !last) return;
        pages.current = Math.max(1, Math.ceil(all.length / PAGE));
        setItems(all);
        setCounts(last.counts);
        setNext(last.next_cursor);
        setError(null);
      } catch (err) {
        if (gen !== generation.current) return;
        if (isInvalidCursor(err) && count > 1) return await loadPages(1, gen);
        setError(failureText(err));
      }
    },
    [fetchPage],
  );

  const start = useCallback(
    (count: number) => {
      const gen = ++generation.current;
      void loadPages(count, gen).then(() => {
        if (gen === generation.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      });
    },
    [loadPages],
  );

  useEffect(() => {
    pages.current = 1;
    setLoading(true);
    setError(null);
    start(1);
    return () => {
      generation.current++;
    };
  }, [start]);

  const showMore = useCallback(() => {
    if (!next) return;
    const gen = ++generation.current;
    setLoadingMore(true);
    fetchPage(next).then(
      (res) => {
        if (gen !== generation.current) return;
        pages.current += 1;
        setItems((prev) => [...prev, ...res.patients]);
        setCounts(res.counts);
        setNext(res.next_cursor);
        setLoadingMore(false);
      },
      (err: unknown) => {
        if (gen !== generation.current) return;
        // The cursor's patient left Dentrix: start over from the first page.
        if (isInvalidCursor(err)) {
          pages.current = 1;
          setLoading(true);
          start(1);
          return;
        }
        setError(failureText(err));
        setLoadingMore(false);
      },
    );
  }, [next, fetchPage, start]);

  const reload = useCallback(() => start(pages.current), [start]);

  return { items, counts, loading, loadingMore, hasMore: next !== null, error, showMore, reload };
}

function Initials({ first, last }: { first: string; last: string }) {
  return (
    <span className="patient-avatar" aria-hidden>
      {initials(`${first} ${last}`)}
    </span>
  );
}

function Labels({ item }: { item: PatientListItem }) {
  const labels = visibleLabels(item.labels).filter((l) => l !== 'new-patient');
  if (labels.length === 0) return null;
  return (
    <span className="tags patient-tags">
      {labels.map((l) => (
        <Tag key={l} tone={TAG_TONES[labelTone(l)]}>
          {LABEL_TEXT[l]}
        </Tag>
      ))}
    </span>
  );
}

/** The list: a table on the desktop split view, rows below it. Search and chips are the route's. */
export function PatientsList({ list, split, selectedId, filtered, onOpen, onClear, canText = false }: {
  list: PatientList;
  split: boolean;
  selectedId: string | null;
  /** a search or a chip is set */
  filtered: boolean;
  onOpen: (id: string) => void;
  onClear: () => void;
  /** each row also offers "Text" (an SMS conversation): on a phone, for staff */
  canText?: boolean;
}) {
  const { items, loading, error } = list;
  const today = practiceToday();

  if (error && items.length === 0) {
    return (
      <Notice tone="error">
        <span>{error}</span>{' '}
        <Button small variant="secondary" onClick={list.reload}>
          Retry
        </Button>
      </Notice>
    );
  }
  if (loading && items.length === 0) return <Spinner />;
  if (items.length === 0) {
    return (
      <Empty>
        <p>No patients match.</p>
        {filtered && (
          <Button variant="secondary" onClick={onClear}>
            Clear search and filters
          </Button>
        )}
      </Empty>
    );
  }

  const rows = items.map((p) => {
    const recall = recallStatus(p, today);
    const selected = p.id === selectedId;
    const name = `${p.first_name} ${p.last_name}`;
    if (!split) {
      const text = canText && p.phone !== null;
      return (
        <li key={p.id} className={text ? 'ib-textable' : undefined}>
          <button type="button" className="patient-row" aria-current={selected ? 'true' : undefined} onClick={() => onOpen(p.id)}>
            <Initials first={p.first_name} last={p.last_name} />
            <span className="patient-row__text">
              <strong dir="auto">{name}</strong>
              <span className="patient-row__sub small">
                <span className={`tone tone--${recall.tone}`}>{recall.text}</span> · {nextVisitText(p.next_visit, today)}
              </span>
            </span>
          </button>
          {/* A sibling of the row's button, never inside it. */}
          {text && <TextButton patientId={p.id} name={name} />}
        </li>
      );
    }
    return (
      <tr key={p.id} className={selected ? 'patients-table__row--selected' : undefined} onClick={() => onOpen(p.id)}>
        <td>
          <button type="button" className="patient-cell" aria-current={selected ? 'true' : undefined}>
            <Initials first={p.first_name} last={p.last_name} />
            <span className="patient-cell__text">
              <strong dir="auto">{name}</strong>
              <span className="muted small">{formatPhone(p.phone) || 'No phone'}</span>
              <Labels item={p} />
            </span>
          </button>
        </td>
        <td>{nextVisitText(p.next_visit, today)}</td>
        <td>
          <span className={`tone tone--${recall.tone}`}>{recall.text}</span>
        </td>
      </tr>
    );
  });

  return (
    <div className="patients-list" aria-busy={loading}>
      {split ? (
        <div className="patients-card">
          <table className="patients-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Next visit</th>
                <th scope="col">Recall</th>
              </tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      ) : (
        <ul className="patients-rows">{rows}</ul>
      )}
      {error && (
        <Notice tone="error">
          <span>{error}</span>{' '}
          <Button small variant="secondary" onClick={list.reload}>
            Retry
          </Button>
        </Notice>
      )}
      {list.hasMore && (
        <div className="patients-more">
          <Button variant="secondary" busy={list.loadingMore} onClick={list.showMore}>
            Show more
          </Button>
        </div>
      )}
    </div>
  );
}
