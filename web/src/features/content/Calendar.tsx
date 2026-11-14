import type { CalendarEntry } from '@contracts';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { navigate, useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { clockTime } from '../../lib/format';
import { INBOX_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { Button, Chip, Empty, Notice, Spinner, Toast } from '../../ui';
import { contentClient, failureCode, type ContentClient } from './api';
import { calendarClient, type CalendarClient, type CalendarWeek } from './calendar-api';
import { agendaGroups, CALENDAR_FOOTER, calendarQuery, calendarSearch, channelDots, dayParts, readyChip, weekLabel, weekNav } from './calendar-model';
import { TYPE_ICONS } from './ItemCard';
import { ItemSheet } from './ItemSheet';
import { CHANNEL_NAMES, TYPE_LABELS } from './model';
import './content.css';
import './calendar.css';

/** One entry: the time, the type icon, a one-line title and a dot per channel. Scheduled is accent-2, published success. */
function Entry({ entry, onOpen }: { entry: CalendarEntry; onOpen: (id: number) => void }) {
  const Icon = TYPE_ICONS[entry.type];
  const dots = channelDots(entry.channels);
  const names = entry.channels.map((c) => CHANNEL_NAMES[c]).join(', ');
  return (
    <li>
      <button type="button" className={`cal-entry cal-entry--${entry.status}`} onClick={() => onOpen(entry.id)} aria-label={`${entry.status === 'published' ? 'Published' : 'Scheduled'} ${clockTime(entry.at)}: ${entry.title}`}>
        <span className="cal-entry__top">
          <span className="cal-entry__time">{clockTime(entry.at)}</span>
          <Icon size={13} strokeWidth={2.4} aria-hidden />
          <span className="cal-entry__type">{TYPE_LABELS[entry.type]}</span>
        </span>
        <span className="cal-entry__title" title={entry.title}>
          {entry.title}
        </span>
        <span className="cal-dots" title={names}>
          {dots.shown.map((c) => (
            <span key={c} className="cal-dot" aria-hidden />
          ))}
          {dots.more > 0 && <span className="cal-dots__more">+{dots.more}</span>}
        </span>
      </button>
    </li>
  );
}

function Grid({ data, onOpen }: { data: CalendarWeek; onOpen: (id: number) => void }) {
  return (
    <div className="cal-grid">
      {data.days.map((d) => {
        const { weekday, day } = dayParts(d.date);
        const today = d.date === data.today;
        return (
          <section key={d.date} className={`cal-day${today ? ' cal-day--today' : ''}${d.closed ? ' cal-day--closed' : ''}`} aria-label={`${weekday} ${day}`}>
            <header className="cal-day__head">
              <span className="cal-day__weekday">{weekday}</span>
              <span className="cal-day__num">{day}</span>
              {today && <span className="cal-day__tag">Today</span>}
              {d.closed && <span className="cal-day__tag cal-day__tag--closed">Closed</span>}
            </header>
            <ul className="cal-day__list">{d.entries.map((e) => <Entry key={e.id} entry={e} onOpen={onOpen} />)}</ul>
          </section>
        );
      })}
    </div>
  );
}

function Agenda({ data, onOpen }: { data: CalendarWeek; onOpen: (id: number) => void }) {
  return (
    <div className="cal-agenda">
      {agendaGroups(data.days, data.today).map((g) =>
        g.kind === 'quiet' ? (
          <p key={g.from} className="cal-quiet">
            <span className="cal-quiet__days">{g.label}</span> · Nothing scheduled
          </p>
        ) : (
          <section key={g.date} className={`cal-day cal-day--agenda${g.today ? ' cal-day--today' : ''}${g.closed ? ' cal-day--closed' : ''}`} aria-label={g.heading}>
            <header className="cal-day__head">
              <span className="cal-day__weekday">{g.heading}</span>
              {g.today && <span className="cal-day__tag">Today</span>}
              {g.closed && <span className="cal-day__tag cal-day__tag--closed">Closed</span>}
            </header>
            {g.entries.length > 0 ? <ul className="cal-day__list">{g.entries.map((e) => <Entry key={e.id} entry={e} onOpen={onOpen} />)}</ul> : <p className="cal-quiet">Nothing scheduled</p>}
          </section>
        ),
      )}
    </div>
  );
}

/**
 * The Calendar tab (plan FD-76 "Web", spec §6.9): a Monday-to-Sunday week of scheduled and published items, the week
 * and an open item on the URL (`?week=`, `?item=`). An entry opens FD-75's item sheet, which reschedules; a change
 * there reloads the week. Below 768px the grid is an agenda.
 */
export function Calendar({ client = calendarClient, items = contentClient }: { client?: CalendarClient; items?: ContentClient }) {
  const { me } = useSession();
  const canAct = me !== null && me.user.kind === 'staff';
  const wide = useMediaQuery(INBOX_SPLIT_QUERY);
  const query = calendarQuery(useSearch());
  const [data, setData] = useState<CalendarWeek | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    client.calendar(query.week).then(
      (week) => alive && setData(week),
      (err: unknown) => {
        console.warn('content calendar failed', failureCode(err));
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [client, query.week, round]);

  const go = useCallback((q: { week: string | null; item: number | null }) => navigate(`${window.location.pathname}${calendarSearch(q)}`, { replace: true, keepScroll: true }), []);
  const open = (id: number): void => go({ ...query, item: id });
  const nav = data === null ? null : weekNav(data.week, data.today);
  const chip = data === null ? null : readyChip(data.ready_to_schedule);

  return (
    <div className="cal">
      <div className="cal-head">
        <div className="cal-head__nav">
          <Button variant="secondary" small onClick={() => nav && go({ week: nav.prev, item: null })} disabled={nav === null} aria-label="Previous week">
            <ChevronLeft size={16} aria-hidden />
          </Button>
          <Button variant="secondary" small onClick={() => nav && go({ week: nav.next, item: null })} disabled={nav === null} aria-label="Next week">
            <ChevronRight size={16} aria-hidden />
          </Button>
          <Button variant="secondary" small onClick={() => go({ week: null, item: null })} disabled={nav === null || nav.onThisWeek}>
            This week
          </Button>
          <h2 className="cal-head__range">{data === null ? '' : weekLabel(data.week)}</h2>
        </div>
        {chip !== null && (
          <Chip selected={false} onClick={() => navigate('/content?status=approved')}>
            {chip}
          </Chip>
        )}
      </div>

      {data === null ? (
        failed ? <Notice tone="error">The calendar could not load.</Notice> : <Spinner />
      ) : wide ? (
        <Grid data={data} onOpen={open} />
      ) : (
        <Agenda data={data} onOpen={open} />
      )}
      {data !== null && failed && <Notice tone="warn">The calendar could not refresh. Showing the last answer.</Notice>}
      {data !== null && data.days.every((d) => d.entries.length === 0) && wide && <Empty>Nothing scheduled or published this week.</Empty>}
      <p className="cal-foot muted small">{CALENDAR_FOOTER}</p>

      <ItemSheet
        id={query.item}
        client={items}
        canAct={canAct}
        onClose={() => go({ ...query, item: null })}
        onChange={() => setRound((n) => n + 1)}
        onCreated={() => setRound((n) => n + 1)}
        onDeleted={() => {
          setToast('Deleted.');
          setRound((n) => n + 1);
          go({ ...query, item: null });
        }}
      />
      {toast && <Toast onClose={() => setToast(null)}>{toast}</Toast>}
    </div>
  );
}
