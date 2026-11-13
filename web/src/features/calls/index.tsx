import type { CallDetail as CallDetailData, CallFilter, CallListItem, CallStats, PracticeProfile } from '@contracts';
import { ChevronLeft, ChevronRight, Phone, PhoneIncoming } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { navigate, useSearch } from '../../app/router';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { api } from '../../lib/api';
import { practiceToday } from '../../lib/format';
import { INBOX_SPLIT_QUERY, DESK_SPLIT_QUERY, useMediaQuery } from '../../lib/useMediaQuery';
import { usePolling } from '../../lib/usePolling';
import { Button, Empty, Notice, Segmented, Sheet, Spinner } from '../../ui';
import { inboxReadOnly } from '../inbox/model';
import { DemoDataNote } from '../demo/DemoDataNote';
import { useDemoNotice } from '../demo/useDemoNotice';
import { TweenText } from '../today/useTween';
import { callsClient, type CallsClient } from './api';
import { CallBackDialog, BookedToast } from './CallBackDialog';
import { CallDetail } from './CallDetail';
import { CallList } from './CallList';
import { CallSheet } from './CallSheet';
import { CoverageControl, type VoiceState } from './CoverageControl';
import { LogCallDialog } from './LogCallDialog';
import { LOG_CALL_LABELS } from './logCall-model';
import { callName, callsNoticeRange, dayLabel, isLive, openByHour, refreshMs, stepDay, tileTexts, type TileText } from './model';
import './calls.css';

const FILTERS: { value: CallFilter; label: string; short: string }[] = [
  { value: 'all', label: 'All', short: 'All' },
  { value: 'agent', label: 'Voice agent', short: 'Agent' },
  { value: 'staff', label: 'Staff', short: 'Staff' },
  { value: 'handed_off', label: 'Handed off', short: 'Handed off' },
];
const VOICE_REFRESH_MS = 60_000;
const DETAIL_LIVE_MS = 3000;

/** The ring of tile 1: a thin circle that fills to the agent's share. */
function Ring({ pct }: { pct: number | null }) {
  return (
    <svg className="calls-tile__ring" viewBox="0 0 44 44" aria-hidden>
      <circle className="calls-ring__track" cx="22" cy="22" r="20" />
      <circle className="calls-ring__fill" cx="22" cy="22" r="20" pathLength={100} strokeDasharray={`${pct ?? 0} 100`} />
    </svg>
  );
}

function Tile({ label, short, text, className = '', children }: { label: string; short: string; text: TileText; className?: string; children?: ReactNode }) {
  return (
    <div className={`calls-tile ${className}`}>
      <span className="calls-tile__label">
        <span className="calls-tile__long">{label}</span>
        <span className="calls-tile__short">{short}</span>
      </span>
      <span className="calls-tile__value">
        <TweenText text={text.value} />
      </span>
      <span className={`calls-tile__line ${text.tone === 'success' ? 'calls-tile__line--ok' : ''}`}>
        {text.tone === 'success' && <span className="calls-tile__check" aria-hidden>✓</span>}
        <TweenText text={text.line} />
      </span>
      {children}
    </div>
  );
}

/** The day's four numbers. Tiles 1, 2 and 4 stay on a phone; the ring and the bars are for the wider page. */
function Tiles({ stats, today, hours, day }: { stats: CallStats; today: boolean; hours: Pick<PracticeProfile, 'hours' | 'holidays'> | null; day: string }) {
  const t = tileTexts(stats, { today });
  const open = hours === null ? null : openByHour(hours, day);
  const peak = Math.max(1, ...stats.by_hour);
  return (
    <div className="calls-tiles">
      <Tile label="Answered by the voice agent" short="by voice agent" text={t.agent} className="calls-tile--agent">
        <Ring pct={stats.agent_pct} />
      </Tile>
      <Tile label={today ? 'Calls today' : 'Calls'} short={today ? 'calls today' : 'calls'} text={t.calls} className="calls-tile--calls">
        <div className="calls-bars" aria-hidden>
          {stats.by_hour.map((n, h) => (
            <i key={h} className={open?.[h] ? 'calls-bars__open' : ''} style={{ height: `${Math.max(6, (n / peak) * 100)}%` }} />
          ))}
        </div>
      </Tile>
      <Tile label="Visits booked by phone" short="booked" text={t.booked} className="calls-tile--booked" />
      <Tile label="Missed calls" short="missed" text={t.missed} className="calls-tile--missed" />
    </div>
  );
}

/** "‹ Today ›": the forward arrow is off on today, and stepping forward onto today returns to it. */
function DayStepper({ day, onChange }: { day: string | null; onChange: (next: string | null) => void }) {
  const today = practiceToday();
  const shown = day ?? today;
  return (
    <div className="calls-day" role="group" aria-label="Day">
      <button type="button" className="icon-btn" aria-label="Previous day" onClick={() => onChange(stepDay(shown, -1))}>
        <ChevronLeft size={18} aria-hidden />
      </button>
      <span className="calls-day__label" aria-live="polite">
        {dayLabel(shown, today)}
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-label="Next day"
        disabled={day === null}
        onClick={() => {
          const next = stepDay(shown, 1);
          onChange(next >= today ? null : next);
        }}
      >
        <ChevronRight size={18} aria-hidden />
      </button>
    </div>
  );
}

/** One call with its transcript, read when `id` changes and again every 3 s while the call is live. */
function useCallDetail(id: number | null, client: CallsClient): { call: CallDetailData | null; failed: boolean } {
  const [call, setCall] = useState<CallDetailData | null>(null);
  const [failed, setFailed] = useState(false);
  const live = call !== null && call.id === id && isLive(call);
  useEffect(() => {
    setCall(null);
    setFailed(false);
    if (id === null) return;
    let alive = true;
    client.get(id).then(
      (c) => alive && setCall(c),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [id, client]);
  useEffect(() => {
    if (!live || id === null) return;
    let alive = true;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      client.get(id).then(
        (c) => alive && setCall(c),
        () => {},
      );
    }, DETAIL_LIVE_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [live, id, client]);
  return { call: call !== null && call.id === id ? call : null, failed };
}

/**
 * The Calls page (plan FD-65, spec §6.10): the coverage pill, the day's four tiles, the filters and day stepper, the
 * list and a detail (a right column from 1100 px, a sheet below, the call sheet on a phone). `/calls?id=<id>` opens a
 * call, on its own practice day.
 */
export function CallsPage({ client = callsClient }: { client?: CallsClient }) {
  const { me } = useSession();
  const admin = me !== null && navRoleOf(me.user) === 'admin';
  const canText = me !== null && !inboxReadOnly(me.user);
  // The owner never writes to the desk's record, as in the inbox: the button is not shown.
  const canLog = canText;
  const desk = useMediaQuery(DESK_SPLIT_QUERY);
  const phone = !useMediaQuery(INBOX_SPLIT_QUERY);
  const search = useSearch();
  const idParam = Number(search.get('id'));
  const selectedId = Number.isInteger(idParam) && idParam > 0 ? idParam : null;

  const [filter, setFilter] = useState<CallFilter>('all');
  const [day, setDay] = useState<string | null>(null);
  const [more, setMore] = useState<{ rows: CallListItem[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [dialog, setDialog] = useState<CallDetailData | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [logging, setLogging] = useState(false);

  // The day's first page: every 3 s while a call on it is live, else every 30 s while the tab is visible, and on focus.
  const first = useRef<CallListItem[]>([]);
  const load = useCallback(() => client.list({ filter, ...(day === null ? {} : { day }) }), [client, filter, day]);
  const { data, error, refresh } = usePolling(load, [filter, day], refreshMs(first.current));
  first.current = data?.calls ?? [];
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);
  useEffect(() => setMore(null), [filter, day]);

  const { data: voice, refresh: refreshVoice, set: setVoice } = usePolling(useCallback(() => client.settings(), [client]), [], VOICE_REFRESH_MS);
  const [profile, setProfile] = useState<PracticeProfile | null>(null);
  useEffect(() => {
    // The open hours only tint the bars: a failure leaves them plain.
    api('GET /api/practice/profile').then(
      (r) => setProfile(r.profile),
      () => {},
    );
  }, []);

  const { call: detail, failed } = useCallDetail(selectedId, client);
  // A call opened by its link shows its own day: the stepper moves there, once per call.
  const stepped = useRef<number | null>(null);
  useEffect(() => {
    if (detail === null || stepped.current === detail.id) return;
    stepped.current = detail.id;
    const own = practiceToday(new Date(detail.started_at));
    setDay(own === practiceToday() ? null : own);
  }, [detail]);

  const open = (id: number | null): void => navigate(id === null ? '/calls' : `/calls?id=${id}`, { keepScroll: true });

  const rows = [...(data?.calls ?? []), ...(more?.rows ?? []).filter((r) => !(data?.calls ?? []).some((c) => c.id === r.id))];
  const next = more === null ? (data?.next_before ?? null) : more.next;
  const showMore = async (): Promise<void> => {
    if (next === null) return;
    setLoadingMore(true);
    try {
      const page = await client.list({ filter, ...(day === null ? {} : { day }), before: next });
      setMore({ rows: [...(more?.rows ?? []), ...page.calls], next: page.next_before });
    } catch {
      // The button stays: another press tries again.
    } finally {
      setLoadingMore(false);
    }
  };

  const demoNotice = useDemoNotice(callsNoticeRange(day, practiceToday()));
  const noLine = voice !== null && !voice.ready.channel;
  const voiceState: VoiceState | null = voice;
  const onBooked = (text: string): void => {
    setToast(text);
  };
  const callBack = detail === null ? undefined : () => setDialog(detail);

  const panel =
    selectedId === null ? null : detail !== null ? (
      <CallDetail call={detail} onCallBack={callBack!} inSheet={!desk} />
    ) : failed ? (
      <Notice tone="error">This call could not be loaded.</Notice>
    ) : (
      <Spinner />
    );

  return (
    <div className="calls">
      <header className="calls-head">
        <div className="calls-head__text">
          <p className="calls-eyebrow">Calls · Voice agent &amp; front desk</p>
          <h1 className="calls-title">
            <span className="calls-title__full">
              Every call, <span className="calls-title__grad">answered.</span>
            </span>
            <span className="calls-title__short">
              Cal<span className="calls-title__grad">ls</span>
            </span>
          </h1>
          <p className="calls-sub">The voice agent picks up with the same scenarios and guardrails as chat. Hand-offs ring the right team.</p>
        </div>
        <div className="calls-head__actions">
          {canLog && (
            <Button variant="secondary" onClick={() => setLogging(true)}>
              <PhoneIncoming size={16} aria-hidden /> {LOG_CALL_LABELS.open}
            </Button>
          )}
          {voiceState && (
            <CoverageControl
              voice={voiceState}
              admin={admin}
              client={client}
              onSaved={(n) => {
                setVoice(n);
                void refreshVoice();
              }}
            />
          )}
        </div>
      </header>

      {error && data !== null && <Notice tone="warn">Calls could not refresh. Showing the last answer.</Notice>}
      <DemoDataNote notice={demoNotice} />
      {data && <Tiles stats={data.stats} today={day === null} hours={profile} day={day ?? practiceToday()} />}

      <div className="calls-filters">
        <Segmented
          label="Filter calls"
          value={filter}
          onChange={setFilter}
          options={FILTERS.map((f) => ({ value: f.value, label: phone ? f.short : f.label }))}
        />
        <DayStepper day={day} onChange={setDay} />
      </div>

      {data === null ? (
        error ? <Notice tone="error">Calls could not load.</Notice> : <Spinner />
      ) : (
        <div className={`calls-grid ${desk ? 'calls-grid--split' : ''}`}>
          <div className="calls-main">
            {rows.length === 0 ? (
              noLine ? (
                <Notice>Calls show up here once a phone line is connected.</Notice>
              ) : (
                <Empty>No calls on this day.</Empty>
              )
            ) : (
              <CallList calls={rows} selectedId={selectedId} hasMore={next !== null} loadingMore={loadingMore} onMore={() => void showMore()} />
            )}
          </div>
          {desk && (
            <aside className="calls-side" aria-label="Call">
              {panel ?? (
                <div className="calls-side__empty">
                  <Phone size={20} aria-hidden />
                  <p className="muted">Pick a call to read its summary and transcript.</p>
                </div>
              )}
            </aside>
          )}
        </div>
      )}

      {!desk && selectedId !== null && (
        <Sheet open title={detail === null ? 'Call' : callName(detail)} onClose={() => open(null)}>
          {detail !== null && phone ? <CallSheet call={detail} canText={canText} onCallBack={callBack!} /> : panel}
        </Sheet>
      )}
      {dialog && <CallBackDialog target={{ call_id: dialog.id }} handoffTeam={dialog.handoff_team} client={client} onClose={() => setDialog(null)} onBooked={onBooked} />}
      {logging && (
        <LogCallDialog
          client={client}
          onClose={() => setLogging(false)}
          onLogged={() => {
            setToast(LOG_CALL_LABELS.logged);
            void refresh();
          }}
        />
      )}
      {toast && <BookedToast onClose={() => setToast(null)}>{toast}</BookedToast>}
    </div>
  );
}
