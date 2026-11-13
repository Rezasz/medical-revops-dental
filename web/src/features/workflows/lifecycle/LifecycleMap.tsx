import type { DemoNotice, LifecycleStageView } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { Link } from '../../../app/router';
import { errorMessage } from '../../../lib/api';
import { Notice, Spinner } from '../../../ui';
import { DemoDataNote } from '../../demo/DemoDataNote';
import { fetchLifecycle, workflowPath } from '../api';
import { FlowSvg } from '../diagram/FlowDiagram';
import { buildLifecycleFlow, lifecycleLabel, lifecycleNotice, MIN_LIFECYCLE_WIDTH, NOT_COVERED, stageChips, stageWords, workflowLine } from './lifecycleFlow';
import './lifecycle.css';

const HINT = 'Click a stage to see its workflows.';
const NONE = 'No workflow covers this stage yet.';

/** A stage's workflows as links to their pages, each with its figures for the last 7 days; a gap says so. */
function StageWorkflows({ stage }: { stage: LifecycleStageView }) {
  if (stage.workflows.length === 0) return <p className="lc-none muted">{NONE}</p>;
  return (
    <ul className="lc-workflows">
      {stage.workflows.map((w) => (
        <li key={w.key} className={`lc-workflow${w.status === 'off' ? ' lc-workflow--off' : ''}`}>
          <Link to={workflowPath(w.key)} className="lc-workflow__name" dir="auto">{w.name}</Link>
          <span className="lc-workflow__status">{w.status === 'on' ? 'On' : 'Off'}</span>
          <span className="lc-workflow__line">{workflowLine(w)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Below 768 px: the stages as a vertical list, with the same words, chips and links, and no picture. */
function StageList({ stages }: { stages: LifecycleStageView[] }) {
  return (
    <ol className="lc-list">
      {stages.map((s) => (
        <li key={s.key} className="lc-stage">
          <h3 className="lc-stage__title">{stageWords(s)}</h3>
          <p className="lc-chips">
            {stageChips(s).map((c, i) => (
              <span key={i} className={`lc-chip lc-chip--${c.tone}`}>{c.text}</span>
            ))}
          </p>
          <StageWorkflows stage={s} />
        </li>
      ))}
    </ol>
  );
}

function JourneyMap({ stages }: { stages: LifecycleStageView[] }) {
  const flow = useMemo(() => buildLifecycleFlow(stages), [stages]);
  const [picked, setPicked] = useState<string | null>(null);
  const stage = stages.find((s) => s.key === picked) ?? null;
  return (
    <div className="lc-map">
      <div className="flow-scroll" role="region" aria-label="Diagram, scroll sideways" tabIndex={0} style={{ '--flow-min': `${MIN_LIFECYCLE_WIDTH}px` } as React.CSSProperties}>
        <FlowSvg flow={flow} label={lifecycleLabel(stages)} hint={HINT} selected={picked} onSelect={(id) => setPicked((cur) => (cur === id ? null : id))} />
      </div>
      {stage && (
        <section className="lc-open" aria-label={`${stage.label} workflows`}>
          <h3 className="lc-open__title">{stageWords(stage)}</h3>
          {!stage.covered && <p className="lc-open__gap">{NOT_COVERED}: no workflow on this stage is switched on.</p>}
          <StageWorkflows stage={stage} />
        </section>
      )}
    </div>
  );
}

/**
 * The patient lifecycle map (FD-104): the journey from confirmation to AR, with the workflows that cover each stage and the
 * people at it now. Read once when the tab opens, with no polling: the numbers are a picture of the day.
 */
export function LifecycleMap({ narrow }: { narrow: boolean }) {
  const [stages, setStages] = useState<LifecycleStageView[] | null>(null);
  const [notice, setNotice] = useState<DemoNotice | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchLifecycle().then(
      (res) => {
        if (!alive) return;
        setStages(res.stages);
        setNotice(lifecycleNotice(res));
      },
      (err: unknown) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, []);

  if (error) return <Notice tone="error">{error}</Notice>;
  if (!stages) return <Spinner />;
  return (
    <div className="lc">
      <DemoDataNote notice={notice} />
      {narrow ? <StageList stages={stages} /> : <JourneyMap stages={stages} />}
    </div>
  );
}
