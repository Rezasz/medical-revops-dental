import type { WorkflowDetail } from '@contracts';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { useLive } from './context';
import { PATTERN_VIEWS } from './patterns';
import { visiblePanels, WORKFLOW_PANELS } from './panels';

/** The Diagram tab: the pattern's live diagram, and under it the panels for the workflow's kind. */
export function DiagramTab({ workflow }: { workflow: WorkflowDetail }) {
  const { live } = useLive();
  const { me } = useSession();
  const admin = me ? navRoleOf(me.user) === 'admin' : false;
  const view = PATTERN_VIEWS.find((v) => v.pattern === workflow.pattern);
  const panels = visiblePanels(WORKFLOW_PANELS, admin, workflow.kind);
  return (
    <>
      {view ? <view.Diagram workflow={workflow} live={live} /> : null}
      {panels.map(({ title, Panel }) => (
        <section key={title} className="wf-panel">
          <h3 className="wf-panel__title">{title}</h3>
          <Panel workflow={workflow} />
        </section>
      ))}
    </>
  );
}
