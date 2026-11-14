import { MODEL_TASKS, type LlmProvider, type ModelChoices, type ModelsView, type ModelTask } from '@contracts';
import { useEffect, useState } from 'react';
import { Button, Field, Notice, Select, useAction } from '../../ui';
import { integrationsApi, refusalWords } from './api';
import { checkLine, modelBlock, TASK_HINTS, taskLabel, validModelName } from './model';

/**
 * The model per task: a provider, a free-text model and Check for each. Saving writes only the changed tasks. A task
 * whose provider has no key names it, and its Check is off.
 */
export function Models({ view, onSaved }: { view: ModelsView; onSaved: (v: ModelsView) => void }) {
  const [draft, setDraft] = useState<ModelChoices>(view.choices);
  useEffect(() => setDraft(view.choices), [view.choices]);
  const [checked, setChecked] = useState<Partial<Record<ModelTask, { ok: boolean; text: string }>>>({});
  const [checking, setChecking] = useState<ModelTask | null>(null);

  const changed = MODEL_TASKS.filter((t) => draft[t].provider !== view.choices[t].provider || draft[t].model !== view.choices[t].model);
  const invalid = MODEL_TASKS.filter((t) => !validModelName(draft[t].model));
  const save = useAction(async () => {
    const next = await integrationsApi.saveModels(Object.fromEntries(changed.map((t) => [t, draft[t]])));
    setChecked({});
    onSaved(next);
  });

  async function check(task: ModelTask) {
    setChecking(task);
    try {
      const line = checkLine(await integrationsApi.checkModel(task));
      setChecked((c) => ({ ...c, [task]: line }));
    } catch (err) {
      setChecked((c) => ({ ...c, [task]: { ok: false, text: refusalWords(err) } }));
    } finally {
      setChecking(null);
    }
  }

  const providerOptions = view.providers.map((p) => ({ value: p.provider, label: p.label }));
  return (
    <div className="ig-models" aria-label="Model per task">
      <h4 className="ig-models__title">Model per task</h4>
      <ul className="ig-models__list">
        {MODEL_TASKS.map((task) => {
          const block = modelBlock(task, view);
          const unsaved = changed.includes(task);
          const result = checked[task];
          return (
            <li key={task} className="ig-model">
              <div className="ig-model__label">
                <strong>{taskLabel(task)}</strong>
                {TASK_HINTS[task] && <span className="muted small">{TASK_HINTS[task]}</span>}
              </div>
              <div className="ig-model__inputs">
                <Select
                  label="Provider"
                  value={draft[task].provider}
                  options={providerOptions}
                  onChange={(provider: LlmProvider) => setDraft((d) => ({ ...d, [task]: { ...d[task], provider } }))}
                />
                <Field
                  label="Model"
                  value={draft[task].model}
                  maxLength={120}
                  autoComplete="off"
                  error={invalid.includes(task) ? 'Letters, digits and . _ : / - only' : null}
                  onChange={(model) => setDraft((d) => ({ ...d, [task]: { ...d[task], model } }))}
                />
              </div>
              <div className="ig-model__check">
                <Button
                  small
                  variant="secondary"
                  busy={checking === task}
                  disabled={block !== null || unsaved || (checking !== null && checking !== task)}
                  title={unsaved ? 'Save first' : undefined}
                  onClick={() => void check(task)}
                >
                  Check
                </Button>
                {block && <span className="small muted">{block}</span>}
                {result && <span className={`small ${result.ok ? 'ig-ok' : 'ig-bad'}`}>{result.text}</span>}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="row">
        <Button variant="gold" busy={save.busy} disabled={changed.length === 0 || invalid.length > 0} onClick={() => void save.run()}>
          Save models
        </Button>
        {changed.length > 0 && <span className="muted small">{changed.length} changed</span>}
      </div>
      {save.error && <Notice tone="error">{save.error}</Notice>}
    </div>
  );
}
