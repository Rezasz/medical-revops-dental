import type { DailyReport, PatternLive, ReportLive, WorkflowDetail } from '@contracts';
import { useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, errorMessage } from '../../lib/api';
import { Button, Notice, Select } from '../../ui';
import { FlowSvg } from '../workflows/diagram/FlowDiagram';
import { useNow } from '../workflows/useLiveData';
import { useLive } from '../workflows/context';
import { DraftPreviewContext } from '../workflows/draftContext';
import { reportCalls, type ReportCalls } from './api';
import { buildReportFlow, reportDiagramLabel, type ReportDraft } from './reportFlow';
import { REPORT_VIEWS } from './views';
import './daily-reports.css';

/** The picture of a report workflow, from its live answer and, in the settings form, the unsaved values. */
export function ReportFlowPicture({ workflow, live, draft, now }: { workflow: WorkflowDetail; live: ReportLive | null; draft?: ReportDraft; now: Date }) {
  const flow = useMemo(() => buildReportFlow(workflow, live, now, draft), [workflow, live, now, draft]);
  return (
    <div className="wf-diagram__svg">
      <FlowSvg flow={flow} label={reportDiagramLabel(workflow, live)} />
    </div>
  );
}

/** The report of a chosen day, with "Prepare now" for an admin; the days are the last 30 prepared. */
export function ReportDays({ workflowKey, admin, calls = reportCalls }: { workflowKey: string; admin: boolean; calls?: ReportCalls }) {
  const [days, setDays] = useState<string[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [report, setReport] = useState<DailyReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDays = async (): Promise<string[]> => {
    const { days: d } = await calls.days(workflowKey);
    setDays(d);
    return d;
  };
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const d = await loadDays();
        if (live && d[0]) setPicked((cur) => cur ?? d[0] ?? null);
      } catch (err) {
        if (live) setError(errorMessage(err));
      }
    })();
    return () => {
      live = false;
    };
    // The days load once per workflow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflowKey]);
  useEffect(() => {
    if (picked === null) return;
    let live = true;
    calls.day(workflowKey, picked).then(
      (r) => live && (setReport(r.report), setError(null)),
      (err: unknown) => live && setError(errorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, [calls, workflowKey, picked]);

  const prepare = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const r = await calls.run(workflowKey);
      await loadDays();
      setPicked(r.report.day);
      setReport(r.report);
    } catch (err) {
      // The console gets the code and nothing else.
      console.warn('prepare now refused', err instanceof ApiError ? err.code : 'network');
      setError(err instanceof ApiError && err.status === 409 ? 'Switch the workflow on to prepare it.' : "Couldn't prepare it. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  const View = REPORT_VIEWS[workflowKey];
  return (
    <section className="rep-days" aria-label="Prepared reports">
      <div className="rep-days__bar">
        <h3 className="rep-days__title">Prepared reports</h3>
        {days && days.length > 0 && (
          <Select<string> label="Day" value={picked ?? days[0] ?? ''} options={days.map((d) => ({ value: d, label: d }))} onChange={setPicked} />
        )}
        {admin && <Button variant="secondary" busy={busy} onClick={() => void prepare()}>Prepare now</Button>}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {days !== null && days.length === 0 && !error && <p className="rep-none">Nothing has been prepared yet.</p>}
      {report && (View ? <View report={report} /> : <p className="rep-none">No view for this report.</p>)}
    </section>
  );
}

/**
 * A report workflow's Diagram tab: the picture, then the reports it has prepared. The clock ticks once a minute so
 * "Next in" and the pulse stay true. Inside the settings form (DraftPreviewContext) it is the picture alone, drawn from the
 * form's unsaved values.
 */
export function ReportDiagram({ workflow, live }: { workflow: WorkflowDetail; live: PatternLive | null }) {
  const { admin } = useLive();
  const now = useNow(60_000);
  const preview = useContext(DraftPreviewContext);
  if (workflow.pattern !== 'report') return null;
  const report = live?.pattern === 'report' ? live.report : null;
  if (preview) {
    // `workflow` holds the unsaved values; the saved ones are the baseline the picture compares them with.
    const s = workflow.settings;
    const draft: ReportDraft = {
      team_key: typeof s['team_key'] === 'string' ? s['team_key'] : null,
      at: typeof s['at'] === 'string' ? s['at'] : '07:00',
      days: Array.isArray(s['days']) ? s['days'] : [],
      push: s['push'] === 'off' ? 'off' : 'on',
    };
    return (
      <div className="wf-diagram">
        <ReportFlowPicture workflow={{ ...workflow, settings: preview.saved } as WorkflowDetail} live={report} draft={draft} now={now} />
      </div>
    );
  }
  return (
    <div className="rep-diagram">
      <div className="wf-diagram">
        <ReportFlowPicture workflow={workflow} live={report} now={now} />
      </div>
      <ReportDays workflowKey={workflow.key} admin={admin} />
    </div>
  );
}
