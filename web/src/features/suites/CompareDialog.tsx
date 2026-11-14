import type { CompareView, ModelOption, TestSuiteView } from '@contracts';
import { useEffect, useState } from 'react';
import { api, ApiError, errorMessage } from '../../lib/api';
import { Notice, Select, Sheet, Spinner } from '../../ui';
import { DialogFooter, DialogLayout } from '../workflows/SwitchDialog';
import { choiceOf, compareRefusalText, optionKey } from './compare-model';

export const COMPARE_NEEDS_TWO = 'Set up at least two models on the Integrations screen to compare them.';

/**
 * Compare models (FD-105, admins): two Selects over the models the Integrations screen has ready, and Run comparison.
 * The suite runs once on each, one after the other, as a dry run: nothing is sent to a patient. `onStarted` gets the
 * new comparison, which the suite view then shows.
 */
export function CompareDialog({ suite, onClose, onStarted }: { suite: TestSuiteView; onClose: () => void; onStarted: (view: CompareView) => void }) {
  const [models, setModels] = useState<ModelOption[] | null>(null);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api('GET /api/tests/models').then(
      (r) => {
        if (!alive) return;
        setModels(r.models);
        setA(r.models[0] ? optionKey(r.models[0]) : '');
        setB(r.models[1] ? optionKey(r.models[1]) : '');
      },
      (err) => alive && setError(compareRefusalOrMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, []);

  const options = (models ?? []).map((m) => ({ value: optionKey(m), label: m.label }));
  const choiceA = models ? choiceOf(models, a) : null;
  const choiceB = models ? choiceOf(models, b) : null;
  const same = a !== '' && a === b;
  const ready = choiceA !== null && choiceB !== null && !same;

  const run = async (): Promise<void> => {
    if (!choiceA || !choiceB) return;
    setBusy(true);
    setError(null);
    try {
      const { comparison } = await api('POST /api/tests/suites/:id/compare', { params: { id: String(suite.id) }, body: { a: choiceA, b: choiceB } });
      onStarted(comparison);
    } catch (err) {
      setError(compareRefusalOrMessage(err));
      setBusy(false);
    }
  };

  return (
    <Sheet open title="Compare models" onClose={onClose}>
      <DialogLayout footer={<DialogFooter onCancel={onClose} confirm={{ label: 'Run comparison', busy, disabled: !ready, onClick: () => void run() }} />}>
        <p className="muted small">
          “{suite.name}” runs once on each model, one after the other. Each run is a dry run: nothing is sent to a patient.
        </p>
        {models === null ? (
          error ? null : <Spinner />
        ) : models.length < 2 ? (
          <Notice tone="warn">{COMPARE_NEEDS_TWO}</Notice>
        ) : (
          <>
            <Select<string> label="Model A" value={a} options={options} onChange={setA} />
            <Select<string> label="Model B" value={b} options={options} onChange={setB} />
            {same && <p className="small cv-same">{compareRefusalText('same_model')}</p>}
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </DialogLayout>
    </Sheet>
  );
}

/** A refusal's words by its code; anything else (a lost connection) keeps the message the call threw. */
function compareRefusalOrMessage(err: unknown): string {
  return err instanceof ApiError ? compareRefusalText(err.code) : errorMessage(err);
}
