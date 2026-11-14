import type { IntegrationToolCallResponse, ToolDef } from '@contracts';
import { useState } from 'react';
import { errorMessage } from '../../lib/api';
import { Button, Field, Notice, Select, Spinner, useAction } from '../../ui';
import { integrationsApi } from './api';
import { parseArgs } from './model';

/**
 * "Try a read tool" (FD-92's routes, unchanged): a read tool of this category's connectors, its arguments as JSON, and
 * Call. Write tools are never listed. It loads when opened, so a closed panel calls nothing.
 */
export function ToolPanel({ roles }: { roles: string[] }) {
  const [open, setOpen] = useState(false);
  const [tools, setTools] = useState<ToolDef[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [args, setArgs] = useState('{}');
  const [answer, setAnswer] = useState<IntegrationToolCallResponse | null>(null);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && tools === null) {
      integrationsApi.readTools().then(
        (r) => {
          const mine = r.tools.filter((t) => roles.some((role) => t.name.startsWith(`${role}__`)));
          setTools(mine);
          setName(mine[0]?.name ?? '');
        },
        (err) => setLoadError(errorMessage(err)),
      );
    }
  }

  const parsed = parseArgs(args);
  const call = useAction(async () => {
    if (!parsed.ok) return;
    setAnswer(null);
    setAnswer(await integrationsApi.callTool(name, parsed.value));
  });

  return (
    <div className="ig-panel">
      <button type="button" className="ig-panel__toggle" aria-expanded={open} onClick={toggle}>
        Try a read tool
      </button>
      {open && (
        <div className="ig-panel__body">
          {loadError ? (
            <Notice tone="error">{loadError}</Notice>
          ) : tools === null ? (
            <Spinner />
          ) : tools.length === 0 ? (
            <p className="muted small">No read tools: enable a connector here first.</p>
          ) : (
            <>
              <Select label="Tool" value={name} options={tools.map((t) => ({ value: t.name, label: t.name }))} onChange={setName} />
              <Field label="Arguments (JSON)" multiline rows={4} value={args} onChange={setArgs} error={parsed.ok ? null : parsed.error} />
              <div>
                <Button small variant="secondary" busy={call.busy} disabled={!parsed.ok || name === ''} onClick={() => void call.run()}>
                  Call
                </Button>
              </div>
              {call.error && <Notice tone="error">{call.error}</Notice>}
              {answer && (
                <div className="ig-panel__answer">
                  <span className="muted small">
                    {answer.ok ? 'Answered' : `Refused: ${answer.error.replace(/_/g, ' ')}`} in {answer.ms} ms
                  </span>
                  {answer.ok && <pre className="ig-panel__pre">{answer.result}</pre>}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
