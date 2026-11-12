import type { AudienceInfo, CadenceSettings, PatternLive, WorkflowDetail } from '@contracts';
import { Bot, ClipboardList, Mail, MessageSquare, Phone, ShieldCheck, User, Users, type LucideIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { buildCadenceFlow, diagramLabel } from './cadenceFlow';
import { cadenceLive, useLive } from './context';
import { FlowSvg } from './diagram/FlowDiagram';
import { drawerInfo, nodeStamp, WORDS } from './model';
import { NodeDrawer } from './NodeDrawer';
import { useScenarioTitles, usePracticeName } from './useNames';

/** The cadence's boxes from this width sit beside the drawer; below it the drawer is a sheet. */
export const DRAWER_QUERY = '(min-width: 768px)';

const stepIcon = (step: CadenceSettings['steps'][number]): LucideIcon => {
  switch (step.kind) {
    case 'message':
      return step.channel === 'email' ? Mail : MessageSquare;
    case 'assistant':
      return Bot;
    case 'call':
      return Phone;
    case 'task':
      return ClipboardList;
  }
};

function CadenceDiagram({ workflow, settings, audience, live }: { workflow: WorkflowDetail; settings: CadenceSettings; audience: AudienceInfo; live: PatternLive | null }) {
  const { admin } = useLive();
  const wide = useMediaQuery(DRAWER_QUERY);
  const practice = usePracticeName();
  const scenarios = useScenarioTitles();
  const teams = useMemo(() => Object.fromEntries(workflow.teams.map((t) => [t.key, t.name])), [workflow.teams]);
  const names = useMemo(() => ({ teams, scenarios, practice }), [teams, scenarios, practice]);
  const counts = cadenceLive(live);
  const flow = useMemo(() => buildCadenceFlow(settings, audience, counts, names), [settings, audience, counts, names]);
  const icons = useMemo<Record<string, LucideIcon>>(
    () => ({
      audience: Users,
      checks: ShieldCheck,
      assistant: Bot,
      staff: User,
      ...Object.fromEntries(settings.steps.map((s) => [`step:${s.id}`, stepIcon(s)])),
    }),
    [settings.steps],
  );
  const [picked, setPicked] = useState<string | null>(null);
  // A box that has gone from the picture (an exit nobody left by any more) closes its drawer.
  const selected = picked && flow.nodes.some((n) => n.id === picked) ? picked : null;
  const info = selected ? drawerInfo(selected, { settings, audience, live: counts, names }) : null;
  const open = selected !== null && info !== null;

  return (
    <div className={`wf-diagram${open && wide ? ' wf-diagram--open' : ''}`}>
      <div className="wf-diagram__svg">
        <FlowSvg flow={flow} label={diagramLabel(settings, audience)} icons={icons} hint={WORDS.diagramHint} selected={selected} onSelect={(id) => setPicked((cur) => (cur === id ? null : id))} />
      </div>
      {open && (
        <NodeDrawer
          key={selected}
          workflowKey={workflow.key}
          nodeId={selected}
          info={info}
          stamp={nodeStamp(selected, counts)}
          admin={admin}
          narrow={!wide}
          onClose={() => setPicked(null)}
        />
      )}
    </div>
  );
}

/** A cadence's live diagram: its settings in the boxes, live counts on every one, and a drawer for who is at the box picked. */
export function LiveDiagram({ workflow, live }: { workflow: WorkflowDetail; live: PatternLive | null }) {
  if (workflow.pattern !== 'cadence') return null;
  return <CadenceDiagram workflow={workflow} settings={workflow.settings} audience={workflow.audience} live={live} />;
}
