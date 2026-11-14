import type { IntegrationCatalog, IntegrationView, ModelsView } from '@contracts';
import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '../../lib/api';
import { Notice, Spinner } from '../../ui';
import { integrationsApi } from './api';
import { Category } from './Category';
import { categoryRows } from './model';
import './integrations.css';

/**
 * Settings → Integrations (FD-83, spec §6.2): everything the front desk talks to, in four categories. Admin only.
 * Secrets are write-only; a failure shows its class in words.
 */
export function IntegrationsPage() {
  const [catalog, setCatalog] = useState<IntegrationCatalog | null>(null);
  const [rows, setRows] = useState<IntegrationView[] | null>(null);
  const [models, setModels] = useState<ModelsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // A row's change can move a role's state, a category's rows and a task's readiness, so all three are read again.
  const load = useCallback(async () => {
    try {
      const [c, r, m] = await Promise.all([integrationsApi.catalog(), integrationsApi.list(), integrationsApi.models()]);
      setCatalog(c);
      setRows(r);
      setModels(m);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);
  useEffect(() => void load(), [load]);

  // Arriving with #ig-channels or #ig-practice (a link from elsewhere) lands on that category once the catalog has drawn it.
  const ready = catalog !== null && rows !== null;
  useEffect(() => {
    if (!ready) return;
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }, [ready]);

  return (
    <div className="ig-page">
      <header className="ig-head">
        <p className="ig-eyebrow">Settings · Integrations</p>
        <h2 className="ig-heading">Everything the front desk talks to</h2>
        <p className="ig-lead muted">Keys are encrypted and never shown again.</p>
      </header>
      {loadError && <Notice tone="error">{loadError}</Notice>}
      {!catalog || !rows ? (
        !loadError && <Spinner />
      ) : (
        categoryRows(catalog, rows).map((c) => (
          <Category key={c.key} category={c} dataMode={catalog.data_mode} models={models} onChanged={() => void load()} onModels={setModels} />
        ))
      )}
    </div>
  );
}
