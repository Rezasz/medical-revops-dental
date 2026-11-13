import type { ContentItem } from '@contracts';
import { useId, useState } from 'react';
import { Button, Empty, Notice, Tag } from '../../ui';
import { failureCode, type ContentClient } from './api';
import { ChannelChips, StatusPill, TypeLine } from './ItemCard';
import { consentLine, contentErrorText, hitLabels, LIMITS } from './model';

/** One in-review item on a phone: the full text, then Request changes (a note, then Send back) and Approve. */
function ApproveCard({ item, client, canAct, onChange }: { item: ContentItem; client: ContentClient; canAct: boolean; onChange: (i: ContentItem) => void }) {
  const [busy, setBusy] = useState<'approve' | 'decline' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changes, setChanges] = useState(false);
  const [note, setNote] = useState('');
  const noteId = useId();
  const labels = hitLabels(item.hits);

  const act = async (what: 'approve' | 'decline'): Promise<void> => {
    setBusy(what);
    setError(null);
    try {
      onChange(what === 'approve' ? await client.approve(item.id, item.version) : await client.decline(item.id, note.trim() === '' ? null : note.trim()));
    } catch (err) {
      console.warn('content approval failed', what, failureCode(err));
      setError(contentErrorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <article className="ct-approve" aria-label={item.title}>
      <header className="ct-card__head">
        <TypeLine item={item} />
        <StatusPill status={item.status} />
      </header>
      <h3 className="ct-card__title" dir="auto">
        {item.title}
      </h3>
      <p className="ct-approve__body" dir="auto">
        {item.body}
      </p>
      {item.visual && (
        <p className="ct-approve__visual small" dir="auto">
          <span className="muted">Picture: </span>
          {item.visual}
        </p>
      )}
      <p className="small muted">{item.source_label}</p>
      {item.featured !== null && <p className={`ct-consent ct-consent--${item.featured.consent}`}>{consentLine(item.featured)}</p>}
      <ChannelChips item={item} />
      {labels.length > 0 && (
        <div className="tags" aria-label="Flagged">
          {labels.map((l) => (
            <Tag key={l} tone="red">
              {l}
            </Tag>
          ))}
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {!canAct ? (
        <p className="small muted">Only a named staff member can approve content.</p>
      ) : changes ? (
        <div className="ct-approve__changes">
          <label className="field__label" htmlFor={noteId}>
            What should change? (optional)
          </label>
          <textarea id={noteId} className="textarea" rows={3} maxLength={LIMITS.note} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="ct-approve__buttons">
            <Button variant="secondary" disabled={busy !== null} onClick={() => setChanges(false)}>
              Cancel
            </Button>
            <Button busy={busy === 'decline'} disabled={busy !== null} onClick={() => void act('decline')}>
              Send back
            </Button>
          </div>
        </div>
      ) : (
        <div className="ct-approve__buttons">
          <Button variant="secondary" disabled={busy !== null} onClick={() => setChanges(true)}>
            Request changes
          </Button>
          <Button busy={busy === 'approve'} disabled={busy !== null || labels.length > 0} onClick={() => void act('approve')}>
            Approve
          </Button>
        </div>
      )}
    </article>
  );
}

/** The phone's approval list (plan FD-75, `mobile/10-approve-content.png`): every in-review item with its full text. */
export function ApproveList({ items, client, canAct, onChange }: { items: ContentItem[]; client: ContentClient; canAct: boolean; onChange: (i: ContentItem) => void }) {
  const waiting = items.filter((i) => i.status === 'in_review');
  if (waiting.length === 0) return <Empty>Nothing is waiting for approval.</Empty>;
  return (
    <div className="ct-approve-list">
      {waiting.map((i) => (
        <ApproveCard key={`${i.id}:${i.version}`} item={i} client={client} canAct={canAct} onChange={onChange} />
      ))}
    </div>
  );
}
