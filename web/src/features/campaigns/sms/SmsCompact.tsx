import { useMemo } from 'react';
import { Notice, Spinner } from '../../../ui';
import { WorkflowsContext, type WorkflowsCtx } from '../../workflows/context';
import { smsStore, useStore, type SmsStore } from '../api-m5a';
import { SmsView, useAdmin, useSwitching } from './SmsTab';

/** The phone overview: FD-45's own phone rows, the cadence card with `narrow`. A switch still opens `SwitchDialog`, as a sheet. */
export function SmsCompact({ store = smsStore }: { store?: SmsStore }) {
  const admin = useAdmin();
  const { data, failed } = useStore(store);
  const { base, dialog } = useSwitching(store);
  const ctx = useMemo<WorkflowsCtx>(() => ({ admin, narrow: true, ...base }), [admin, base]);

  if (data === null) return failed ? <Notice tone="error">SMS campaigns could not load.</Notice> : <Spinner />;
  return (
    <WorkflowsContext.Provider value={ctx}>
      <SmsView workflows={data.workflows} outreachPaused={data.outreach_paused} admin={admin} narrow />
      {dialog}
    </WorkflowsContext.Provider>
  );
}
