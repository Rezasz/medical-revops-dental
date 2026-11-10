import type { InboxApi, PatientRecord } from '@contracts';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Button, Notice, Sheet, Tag } from '../../ui';
import { PatientPanel } from '../patients/PatientPanel';
import { identityText, type MenuItem } from './actions-model';
import { LinkPatient } from './LinkPatient';
import { OpsDetails } from './OpsDetails';
import { StartConversation } from './StartConversation';
import { ResolveButton, menuFor, type ConversationActions } from './ThreadActions';

type Detail = InboxApi['GET /api/inbox/:id']['res']['conversation'];

/**
 * What sits beside the thread: FD-20's record for a linked patient, a search to link one, or an operations item's
 * details. A third pane (360px) from 1280px, FD-20's sheet below it. The owner reads and never links or messages.
 */
export function RecordPanel({ conversation: c, createdAt, readOnly, meId, pendingDraft, wide, actions, onClose, onRelinked }: {
  conversation: Detail;
  createdAt: string | null;
  readOnly: boolean;
  meId: number | null;
  pendingDraft: boolean;
  /** a pane beside the thread, else a sheet */
  wide: boolean;
  actions: ConversationActions;
  onClose: () => void;
  /** the patient was linked or unlinked: the thread and the list read again */
  onRelinked: () => void;
}) {
  const title = c.kind === 'operations' ? 'Details' : c.patient_id ? c.title : 'Record';
  const menu = readOnly || meId === null ? [] : menuFor(c, pendingDraft, meId);
  const body = (
    <div className="ib-record__body">
      {/* Under a sheet the thread's own error line is covered: an action's refusal shows here too. */}
      {!wide && actions.error && <Notice tone="error">{actions.error}</Notice>}
      {c.kind === 'operations' ? (
        <OpsDetails item={c} createdAt={createdAt} />
      ) : c.patient_id ? (
        <LinkedRecord conversation={c} readOnly={readOnly} onRelinked={onRelinked} actions={recordActions({ readOnly, menu, actions, meId })} />
      ) : readOnly ? (
        <p className="small muted">No patient is linked to this conversation.</p>
      ) : (
        <LinkPatient conversation={c} onLinked={onRelinked} />
      )}
    </div>
  );

  if (!wide) {
    return (
      <Sheet open title={title} onClose={onClose}>
        {body}
      </Sheet>
    );
  }
  return (
    <aside className="ib-record" aria-label="Record">
      <div className="ib-record__head">
        <h2 dir="auto">{title}</h2>
        <button type="button" className="icon-btn" aria-label="Hide record" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </div>
      {body}
    </aside>
  );
}

/** The linked patient: how far the link is trusted, Unlink, and FD-20's record with this thread's actions. */
export function LinkedRecord({ conversation: c, readOnly, onRelinked, actions }: {
  conversation: Pick<Detail, 'id' | 'patient_id' | 'identity'>;
  readOnly: boolean;
  onRelinked: () => void;
  actions: ((record: PatientRecord) => ReactNode) | undefined;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!c.patient_id) return null;

  const unlink = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST /api/inbox/:id/patient', { params: { id: String(c.id) }, body: { patient_id: null } });
      onRelinked();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="ib-identity">
        {c.identity === 'verified' ? <Tag tone="green">{identityText(c.identity)}</Tag> : <span className="ib-identity__no">{identityText(c.identity)}</span>}
        {!readOnly && (
          <Button small variant="ghost" busy={busy} onClick={() => void unlink()}>
            Unlink
          </Button>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <PatientPanel key={c.patient_id} id={c.patient_id} frame="none" actions={actions} />
    </>
  );
}

/** The record's actions in a thread, for staff; the owner gets none. */
export function recordActions({ readOnly, menu, actions, meId }: { readOnly: boolean; menu: MenuItem[]; actions: ConversationActions; meId: number | null }) {
  if (readOnly) return undefined;
  return (record: PatientRecord) => <RecordActions record={record} menu={menu} actions={actions} meId={meId} />;
}

/** The record's actions in a thread: Message, Assign to me and Resolve. */
export function RecordActions({ record, menu, actions, meId }: { record: PatientRecord; menu: MenuItem[]; actions: ConversationActions; meId: number | null }) {
  const assignMe = menu.find((i) => i.id === 'assign_me');
  const resolve = menu.find((i) => i.id === 'resolve' || i.id === 'reopen');
  return (
    <>
      <StartConversation patient={record.patient} />
      {assignMe && meId !== null && (
        <Button small variant="secondary" busy={actions.busy === 'assign'} onClick={() => void actions.assign(meId)}>
          {assignMe.label}
        </Button>
      )}
      <ResolveButton item={resolve} actions={actions} small />
    </>
  );
}
