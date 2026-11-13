import type { PageDetail } from '@contracts';
import { useEffect, useState } from 'react';
import { fullTime } from '../../../lib/format';
import { Button, Notice, Sheet, Spinner } from '../../../ui';
import { failureCode, type EditorClient } from './api';
import { newestFirst } from './editor';

type Version = { version: number; published_at: string; published_by: string | null };

/**
 * The page's latest 20 published versions (plan FD-68), newest first, each with its publish time and author, with Restore. A restore copies the version into the draft; it is
 * published as a separate step. The version numbers share one counter with the drafts, so they skip: they are shown as
 * they are, never as 1, 2, 3.
 */
export function VersionsSheet({ open, pageId, pageName, client, canRestore, onClose, onRestored }: {
  open: boolean;
  pageId: number;
  pageName: string;
  client: EditorClient;
  canRestore: boolean;
  onClose(): void;
  onRestored(detail: PageDetail): void;
}) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setVersions(null);
    setError(null);
    client.versions(pageId).then(
      (v) => live && setVersions(newestFirst(v)),
      (err: unknown) => {
        console.warn('website versions failed', failureCode(err));
        if (live) setError('The versions could not load.');
      },
    );
    return () => {
      live = false;
    };
  }, [open, pageId, client]);

  const restore = async (version: number) => {
    setRestoring(version);
    setError(null);
    try {
      onRestored(await client.restore(pageId, version));
    } catch (err) {
      console.warn('website restore failed', failureCode(err));
      setError("Couldn't restore that version.");
    } finally {
      setRestoring(null);
    }
  };

  return (
    <Sheet open={open} title={`Versions · ${pageName}`} onClose={onClose}>
      <div className="editor-versions">
        <p className="muted small">Restoring puts a version in the draft. Nothing changes on the live site until you publish.</p>
        {error !== null && <Notice tone="error">{error}</Notice>}
        {versions === null ? (
          error === null && <Spinner />
        ) : versions.length === 0 ? (
          <p className="muted">Nothing has been published from here yet.</p>
        ) : (
          <ul className="editor-versions__rows">
            {versions.map((v, i) => (
              <li key={v.version} className="editor-version">
                <span className="editor-version__text">
                  <strong>Version {v.version}</strong>
                  {i === 0 && <span className="editor-version__live"> · live</span>}
                  <span className="muted small">
                    {fullTime(v.published_at)}
                    {v.published_by !== null && ` · ${v.published_by}`}
                  </span>
                </span>
                {canRestore && (
                  <Button variant="secondary" small busy={restoring === v.version} disabled={restoring !== null} aria-label={`Restore version ${v.version}`} onClick={() => void restore(v.version)}>
                    Restore
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
