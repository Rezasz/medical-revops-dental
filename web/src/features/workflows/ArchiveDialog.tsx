import { useState } from 'react';
import { navigate } from '../../app/router';
import { errorMessage } from '../../lib/api';
import { Notice, Sheet } from '../../ui';
import { archiveWorkflow } from './api';
import { archiveSentence } from './newWorkflow';
import { DialogFooter, DialogLayout } from './SwitchDialog';

/** Archive a workflow (FD-46, admins; one that is off and not seeded): confirm in words, then back to the list. */
export function ArchiveDialog({ workflowKey, name, onClose }: { workflowKey: string; name: string; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await archiveWorkflow(workflowKey);
      navigate('/workflows');
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Sheet open title="Archive this workflow?" onClose={onClose}>
      <DialogLayout footer={<DialogFooter onCancel={onClose} confirm={{ label: 'Archive', variant: 'danger', busy, onClick: () => void confirm() }} />}>
        <p dir="auto">{archiveSentence(name)}</p>
        {error && <Notice tone="error">{error}</Notice>}
      </DialogLayout>
    </Sheet>
  );
}
