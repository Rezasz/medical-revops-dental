import type { NightBlock, NightView, WorkflowDetail } from '@contracts';
import { useEffect, useState } from 'react';
import { sessionView, useSession } from '../../app/session';
import { api, errorMessage } from '../../lib/api';
import { Link } from '../../app/router';
import { Button, Notice, useAction } from '../../ui';
import { blockSentence, clockLabel, confirmText, counterLine, endLine, pipDots, PIP_KINDS, PIP_TONES, POLL_MS, positionOf, shouldPoll } from './night';
import './demo.css';

export interface NightData {
  night: NightView | null;
  available: { ok: true; from: string; to: string } | { ok: false; reason: NightBlock };
}

/** The night strip: a band from dusk to dawn, the pips by time, and the demo clock's marker at the night's `at`. */
export function NightStrip({ night }: { night: NightView }) {
  const dots = pipDots(night);
  const at = positionOf(night.at, night.from, night.to);
  return (
    <figure className="night-strip" aria-label="The night so far">
      <div className="night-strip__plot">
        <div className="night-strip__band" aria-hidden />
        {dots.map((d) => (
          <span
            key={d.key}
            className={`night-pip night-pip--${PIP_TONES[d.kind]}`}
            style={{ left: `${d.x * 100}%`, top: `${((d.lane + 0.5) / PIP_KINDS.length) * 100}%` }}
            title={d.title}
          />
        ))}
        <span className="night-strip__marker" style={{ left: `${at * 100}%` }}>
          <span className="night-strip__clock">{clockLabel(night.at)}</span>
        </span>
      </div>
      <figcaption className="night-strip__ends">
        <span>{clockLabel(night.from)}</span>
        <span>{clockLabel(night.to)}</span>
      </figcaption>
      <p className="night-strip__counts" aria-live="polite">
        {counterLine(night.counts) || 'Nothing yet.'}
      </p>
    </figure>
  );
}

/** What the panel shows for one answer from the server; the container below owns the polling and the button's action. */
export function NightPanelView({ data, error, confirming, busy, actionError, onAsk, onCancel, onConfirm }: {
  data: NightData | null;
  error: string | null;
  confirming: boolean;
  busy: boolean;
  actionError: string | null;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!data) return error ? <Notice tone="error">{error}</Notice> : <p className="muted">Loading…</p>;
  const { night, available } = data;
  const end = night ? endLine(night) : null;
  return (
    <div className="night">
      <p className="night__lede muted">Runs demo time from closing to 7:00 AM on the next open day, with the real scheduler and assistant. Fictional patients answer.</p>
      {night ? <NightStrip night={night} /> : null}
      {end ? (
        <div className="night__end">
          <p className="night__end-line">{end}</p>
          {night?.state === 'done' ? (
            <Link to="/today" className="btn">
              Open Today
            </Link>
          ) : null}
        </div>
      ) : null}
      {confirming && available.ok ? (
        <div className="night__confirm" role="group" aria-label="Confirm">
          <p>{confirmText(available.from, available.to)}</p>
          <div className="night__actions">
            <Button busy={busy} onClick={onConfirm}>
              Play the night
            </Button>
            <Button variant="ghost" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="night__actions">
          <Button variant={night?.state === 'done' ? 'secondary' : 'primary'} disabled={!available.ok} onClick={onAsk}>
            Play the night
          </Button>
          {!available.ok ? <p className="night__reason muted">{blockSentence(available.reason)}</p> : null}
        </div>
      )}
      {actionError ? <Notice tone="error">{actionError}</Notice> : null}
      {error && data ? <p className="night__reason muted">{error}</p> : null}
    </div>
  );
}

function NightBody() {
  const [data, setData] = useState<NightData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const running = shouldPoll(data?.night ?? null);

  useEffect(() => {
    let alive = true;
    const load = async (): Promise<void> => {
      try {
        const next = await api('GET /api/demo/night');
        if (!alive) return;
        setData(next);
        setError(null);
      } catch (err) {
        if (alive) setError(errorMessage(err));
      }
    };
    void load();
    // Asks again every 2 s while a night runs, and stops when it has ended.
    if (!running) return () => void (alive = false);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [running]);

  const start = useAction(async () => {
    const res = await api('POST /api/demo/night');
    setData({ night: res.night, available: { ok: false, reason: 'running' } });
    setConfirming(false);
  });

  return (
    <NightPanelView
      data={data}
      error={error}
      confirming={confirming}
      busy={start.busy}
      actionError={start.error}
      onAsk={() => {
        start.setError(null);
        setConfirming(true);
      }}
      onCancel={() => setConfirming(false)}
      onConfirm={() => void start.run()}
    />
  );
}

/** Under Recall's diagram, for admins; staff see nothing. */
export function NightPanel(_props: { workflow: WorkflowDetail }) {
  const { me } = useSession();
  if (!me || sessionView(me).role !== 'admin') return null;
  return <NightBody />;
}
