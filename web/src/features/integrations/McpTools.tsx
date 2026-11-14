import type { ToolsView } from '@contracts';
import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { shortTime } from '../../lib/format';
import { Button, Notice, Spinner, Tag, Toggle, useAction } from '../../ui';
import { integrationsApi, refusalWords } from './api';
import { toolNote } from './model';

/**
 * An MCP connector's tools: Sync tools, the contract check, and a toggle per contract tool. A tool outside the contract
 * is greyed and cannot be turned on; a contract tool the server stopped listing is greyed and keeps its toggle.
 */
export function McpTools({ integrationId, onChanged }: { integrationId: number; onChanged: () => void }) {
  const [view, setView] = useState<ToolsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    integrationsApi.tools(integrationId).then(
      (v) => alive && setView(v),
      (err) => alive && setLoadError(errorMessage(err)),
    );
    return () => void (alive = false);
  }, [integrationId]);

  const sync = useAction(async () => {
    setFailure(null);
    try {
      setView(await integrationsApi.syncTools(integrationId));
      onChanged();
    } catch (err) {
      setFailure(refusalWords(err));
    }
  });
  const toggle = useAction(async (tool: string, allowed: boolean) => {
    setView(await integrationsApi.setTool(integrationId, tool, allowed));
    onChanged();
  });

  if (!view) return loadError ? <Notice tone="error">{loadError}</Notice> : <Spinner />;
  const { check } = view;
  const complete = view.rows.length > 0 && check.available === check.total;
  const syncedAt = view.rows.reduce<string | null>((latest, r) => (latest === null || r.synced_at > latest ? r.synced_at : latest), null);

  return (
    <div className="ig-tools">
      <div className="ig-tools__head">
        <div className="ig-tools__summary">
          <Tag tone={view.rows.length === 0 ? 'muted' : complete ? 'green' : 'orange'}>{view.summary}</Tag>
          {syncedAt && <span className="muted small">Synced {shortTime(syncedAt)}</span>}
        </div>
        <Button small variant="secondary" busy={sync.busy} onClick={() => void sync.run()}>
          <RefreshCw size={14} aria-hidden /> Sync tools
        </Button>
      </div>
      {failure && <Notice tone="error">{failure}</Notice>}
      {toggle.error && <Notice tone="error">{toggle.error}</Notice>}
      {view.rows.length > 0 && (
        <ul className="ig-tools__list" aria-label="Tools">
          {view.rows.map((r) => {
            const note = toolNote(r);
            const greyed = !r.in_contract || !r.listed;
            return (
              <li key={r.tool} className={`ig-tool ${greyed ? 'ig-tool--greyed' : ''}`}>
                <div className="ig-tool__text">
                  <code className="ig-tool__name">{r.tool}</code>
                  {note && <span className="small muted">{note}</span>}
                </div>
                <Toggle
                  checked={r.allowed}
                  disabled={!r.in_contract || toggle.busy}
                  label={<span className="sr-only">Allow {r.tool}</span>}
                  onChange={(on) => void toggle.run(r.tool, on)}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
