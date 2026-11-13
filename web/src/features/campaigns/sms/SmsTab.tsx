import type { WorkflowSummary } from '@contracts';
import { Plus } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { navRoleOf } from '../../../app/nav';
import { useSession } from '../../../app/session';
import { serverNowMs } from '../../../lib/clock';
import { useMediaQuery } from '../../../lib/useMediaQuery';
import { Button, Empty, Notice, Spinner } from '../../../ui';
import { DemoDataNote } from '../../demo/DemoDataNote';
import { useDemoNotice } from '../../demo/useDemoNotice';
import { CAMPAIGNS_WIDE_QUERY } from '../../visibility/model';
import { WorkflowsContext, useWorkflows, type WorkflowsCtx } from '../../workflows/context';
import { WORDS } from '../../workflows/model';
import { NewWorkflowDialog } from '../../workflows/NewWorkflowDialog';
import { PATTERN_VIEWS } from '../../workflows/patterns';
import { SwitchDialog } from '../../workflows/SwitchDialog';
import { usePracticeName } from '../../workflows/useNames';
import { smsStore, useStore, type SmsStore } from '../api-m5a';
import { smsCampaigns, smsNoticeRange, smsTotals, totalsStrip } from '../m5a';
import '../../workflows/workflows.css';
import './sms.css';

export const useAdmin = (): boolean => {
  const { me } = useSession();
  return me !== null && navRoleOf(me.user) === 'admin';
};

const FOOTNOTE = 'Previews fill in a sample first name. Each campaign is the same workflow you see on the Workflows page.';
const NARROW_FOOTNOTE = 'Pause or resume here. Create and edit campaigns on a computer, or ask the AI assistant.';

const CadenceCard = PATTERN_VIEWS.find((v) => v.pattern === 'cadence')!.Card;

/**
 * The cadences as FD-45's own cards, with the week's strip above them. `admin` and `narrow` are the view's own: whatever
 * the context above it says, a person who cannot switch sees a status and no switch. The context's practice, busy key and
 * `onSwitch` are the loader's.
 */
export function SmsView({ workflows, outreachPaused, admin, narrow }: { workflows: WorkflowSummary[]; outreachPaused: boolean; admin: boolean; narrow: boolean }) {
  const outer = useWorkflows();
  const ctx = useMemo<WorkflowsCtx>(() => ({ ...outer, admin, narrow }), [outer, admin, narrow]);
  const campaigns = smsCampaigns(workflows);
  return (
    <WorkflowsContext.Provider value={ctx}>
      <div className="sms">
        {outreachPaused && <Notice tone="warn">{WORDS.paused}</Notice>}
        {!narrow && campaigns.length > 0 && (
          <p className="sms-strip">
            {totalsStrip(smsTotals(workflows)).map((s, i) => (
              <span key={s.label} className={s.accent ? 'sms-strip__accent' : undefined}>
                {i > 0 && ' · '}
                {`${s.value} ${s.label}`}
              </span>
            ))}
            {' · last 7 days'}
          </p>
        )}
        {campaigns.length === 0 ? (
          <Empty>No SMS campaigns yet.</Empty>
        ) : (
          <ul className="wf-cards">
            {campaigns.map((w) => (
              <CadenceCard key={w.key} workflow={w} />
            ))}
          </ul>
        )}
        <p className="sms-foot muted small">{narrow ? NARROW_FOOTNOTE : FOOTNOTE}</p>
      </div>
    </WorkflowsContext.Provider>
  );
}

/**
 * What a tab that draws the cards needs from the Workflows page's wiring: the practice for the sample message, the cadence
 * being switched, and FD-45's `SwitchDialog` for it, on and off alike. A switch's `onDone` reads the list again.
 */
export function useSwitching(store: SmsStore): { base: Pick<WorkflowsCtx, 'practice' | 'busyKey' | 'onSwitch'>; dialog: ReactNode } {
  const practice = usePracticeName();
  const [switching, setSwitching] = useState<{ workflow: WorkflowSummary; to: 'on' | 'off' } | null>(null);
  const base = useMemo(
    () => ({ practice, busyKey: switching?.workflow.key ?? null, onSwitch: (workflow: WorkflowSummary, to: 'on' | 'off') => setSwitching({ workflow, to }) }),
    [practice, switching],
  );
  const dialog = switching && (
    <SwitchDialog
      workflow={switching.workflow}
      to={switching.to}
      onClose={() => setSwitching(null)}
      onDone={() => {
        setSwitching(null);
        void store.refresh();
      }}
    />
  );
  return { base, dialog };
}

/** The SMS tab (plan FD-72, spec §6.9): FD-44's cadences, drawn with FD-45's card. */
export function SmsTab({ store = smsStore }: { store?: SmsStore }) {
  const admin = useAdmin();
  const narrow = !useMediaQuery(CAMPAIGNS_WIDE_QUERY);
  const { data, failed } = useStore(store);
  const { base, dialog } = useSwitching(store);
  const ctx = useMemo<WorkflowsCtx>(() => ({ admin, narrow, ...base }), [admin, narrow, base]);
  // In the tab, not in SmsView: SmsCompact draws SmsView too, and the phone's compact view has no note
  const [opened] = useState(() => serverNowMs());
  const notice = useDemoNotice(smsNoticeRange(opened));

  if (data === null) return failed ? <Notice tone="error">SMS campaigns could not load.</Notice> : <Spinner />;
  return (
    <WorkflowsContext.Provider value={ctx}>
      {failed && <Notice tone="warn">SMS campaigns could not refresh. Showing the last answer.</Notice>}
      <DemoDataNote notice={notice} />
      <SmsView workflows={data.workflows} outreachPaused={data.outreach_paused} admin={admin} narrow={narrow} />
      {dialog}
    </WorkflowsContext.Provider>
  );
}

/** The header's button, for admins: FD-46's New workflow dialog, which goes to the new workflow's settings itself. */
export function SmsActions({ store = smsStore }: { store?: SmsStore }) {
  const admin = useAdmin();
  const { data } = useStore(store);
  const [creating, setCreating] = useState(false);
  if (!admin) return null;
  return (
    <>
      <Button disabled={data === null} onClick={() => setCreating(true)}>
        <Plus size={16} aria-hidden />
        Create campaign
      </Button>
      {creating && data !== null && <NewWorkflowDialog workflows={data.workflows} onClose={() => setCreating(false)} />}
    </>
  );
}
