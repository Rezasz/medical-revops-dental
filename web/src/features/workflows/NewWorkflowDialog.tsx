import type { AudienceInfo, SettingsIssue, WorkflowSummary } from '@contracts';
import { useEffect, useState } from 'react';
import { navigate } from '../../app/router';
import { ApiError, errorMessage } from '../../lib/api';
import { Field, Notice, Segmented, Select, Sheet, Spinner } from '../../ui';
import { createWorkflow, fetchAudiences } from './api';
import { issuesOf } from './editor';
import { audienceOptions, copyOptions, createBody, createIssueText, nameOk, NAME_MAX, settingsPath } from './newWorkflow';
import { DialogFooter, DialogLayout } from './SwitchDialog';

type Mode = 'copy' | 'blank';

/**
 * New workflow (FD-46, admins): a name, then a copy of a cadence or a blank one for an audience from the list the server
 * keeps in code. The server names the key; the page opens its Settings tab. It starts Off, and the dialog says so.
 */
export function NewWorkflowDialog({ workflows, onClose }: { workflows: WorkflowSummary[]; onClose: () => void }) {
  const copies = copyOptions(workflows);
  const [audiences, setAudiences] = useState<AudienceInfo[] | null>(null);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<Mode>(copies.length > 0 ? 'copy' : 'blank');
  const [copyKey, setCopyKey] = useState(copies[0]?.value ?? '');
  const [audience, setAudience] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetchAudiences().then(
      (r) => {
        if (!alive) return;
        setAudiences(r.audiences);
        setAudience((a) => a || (r.audiences[0]?.key ?? ''));
      },
      (err) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, []);

  const picked = audiences?.find((a) => a.key === audience);
  const ready = nameOk(name) && (mode === 'copy' ? copyKey !== '' : audience !== '');

  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const { workflow } = await createWorkflow(createBody(name, mode === 'copy' ? { kind: 'copy', key: copyKey } : { kind: 'blank', audience }));
      navigate(settingsPath(workflow.key));
    } catch (err) {
      const issues: SettingsIssue[] = err instanceof ApiError && err.code === 'invalid_settings' ? issuesOf(err.body) : [];
      setError(err instanceof ApiError && err.code === 'invalid_settings' ? createIssueText(issues) : errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Sheet open title="New workflow" onClose={onClose}>
      <DialogLayout footer={<DialogFooter onCancel={onClose} confirm={{ label: 'Create', busy, disabled: !ready, onClick: () => void create() }} />}>
        <Field label="Name" value={name} maxLength={NAME_MAX} onChange={setName} />
        <Segmented<Mode>
          label="Start from"
          value={mode}
          onChange={setMode}
          options={[
            ...(copies.length > 0 ? [{ value: 'copy' as const, label: 'A copy of' }] : []),
            { value: 'blank' as const, label: 'Blank, for' },
          ]}
        />
        {mode === 'copy' ? (
          <Select<string> label="Copy of" value={copyKey} options={copies} onChange={setCopyKey} />
        ) : audiences === null ? (
          error ? null : <Spinner />
        ) : (
          <>
            <Select<string> label="Audience" value={audience} options={audienceOptions(audiences)} onChange={setAudience} />
            {picked?.description && <p className="muted small">{picked.description}</p>}
          </>
        )}
        <p className="muted small">The new workflow starts Off. You turn it on after you have edited and previewed it.</p>
        {error && <Notice tone="error">{error}</Notice>}
      </DialogLayout>
    </Sheet>
  );
}
