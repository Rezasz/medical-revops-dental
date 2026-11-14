import type { DemoHistoryView, DemoResetView, HistoryBlock } from '@contracts';
import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { Button, Notice, SectionLabel, SettingRow, Spinner } from '../../ui';
import { POLL_MS } from '../demo/night';
import { ResetDialog } from './ResetDialog';
import { ResetSteps } from './ResetSteps';
import { demoTimeLine, generateRefusal, historyLine, resetFailure, stepLabel } from './reset-model';
import './demo-data.css';

interface Loaded {
  history: DemoHistoryView;
  available: { ok: true } | { ok: false; reason: HistoryBlock };
}

/**
 * Demo data (admins, fictional data only): the history the demo holds and a button that resets it (FD-87). The time view answers
 * admins only and says whether the data is fictional, so a refusal or a real install draws nothing. While a reset or the history
 * runs, the card asks again every 2 seconds.
 */
export function DemoDataCard() {
  const [fictional, setFictional] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reset, setReset] = useState<DemoResetView | null>(null);
  const [asking, setAsking] = useState(false);
  const [offsetMs, setOffsetMs] = useState<number | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const sawReset = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    // Each read stands alone: a failed one keeps what the card already shows
    const [, view] = await Promise.all([
      api('GET /api/demo/history').then(setLoaded, () => undefined),
      api('GET /api/demo/reset').then((r) => (setReset(r.reset), r.reset), () => null),
    ]);
    if (view === null) return;
    if (view.state === 'running') sawReset.current = true;
    else if (sawReset.current) {
      // The reset put demo time back to now. While it ran the time view answered 503, so it is read once it is over
      sawReset.current = false;
      await api('GET /api/demo/time').then((t) => setOffsetMs(t.offset_ms), () => undefined);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    api('GET /api/demo/time').then(
      (v) => {
        if (!alive || !v.fictional) return;
        setFictional(true);
        setOffsetMs(v.offset_ms);
        void refresh();
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [refresh]);

  const running = reset?.state === 'running' || loaded?.history.state === 'running';
  useEffect(() => {
    if (!fictional || !running) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [fictional, running, refresh]);

  const generate = async (): Promise<void> => {
    setGenerating(true);
    setGenerateError(null);
    try {
      const res = await api('POST /api/demo/history', { body: {} });
      // The run is in the background: it shows as running at once, and the poll follows it
      setLoaded((l) => (l === null ? l : { ...l, history: res.history }));
    } catch (err) {
      setGenerateError((err instanceof ApiError ? generateRefusal(err.code) : null) ?? errorMessage(err));
    } finally {
      setGenerating(false);
    }
  };

  if (!fictional) return null;
  const resetting = reset?.state === 'running';
  // Only a failure draws a body under the row: an empty one would still draw its divider
  const notice =
    reset?.state === 'running' ? (
      <ResetSteps view={reset} />
    ) : generateError !== null ? (
      <Notice tone="error">{generateError}</Notice>
    ) : reset?.state === 'failed' ? (
      <Notice tone="error">{resetFailure(reset.error_code)}</Notice>
    ) : reset?.state === 'interrupted' ? (
      <Notice tone="warn">The last reset was cut short by a restart. Run it again.</Notice>
    ) : null;
  const sub =
    loaded === null || reset === null ? (
      'Loading…'
    ) : resetting ? (
      `${stepLabel(reset.step)}…`
    ) : (
      <>
        <span className="demo-data__line">{historyLine(loaded.history)}</span>
        {offsetMs !== null && <span className="demo-data__line">{demoTimeLine(offsetMs)}</span>}
      </>
    );
  const mayGenerate = loaded?.available.ok === true && !resetting && loaded.history.state !== 'running';
  return (
    <>
      <SectionLabel>Demo data</SectionLabel>
      <SettingRow
        className="demo-data"
        icon={RotateCcw}
        tone="orange"
        title="Reset the demo"
        sub={sub}
        right={
          loaded === null || reset === null || resetting ? (
            <Spinner />
          ) : (
            <div className="demo-data__actions">
              {mayGenerate && (
                <Button small variant="secondary" busy={generating} onClick={() => void generate()}>
                  Generate
                </Button>
              )}
              <Button small variant="danger" onClick={() => setAsking(true)}>
                Reset demo
              </Button>
            </div>
          )
        }
      >
        {notice}
      </SettingRow>
      <ResetDialog
        open={asking}
        available={loaded?.available ?? null}
        onClose={() => setAsking(false)}
        onStarted={(view) => {
          setAsking(false);
          setReset(view);
        }}
      />
    </>
  );
}
