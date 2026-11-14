import type { IntegrationSecretView } from '@contracts';
import { useId, useState } from 'react';
import { Button, Notice, useAction } from '../../ui';
import { integrationsApi } from './api';
import { secretLine } from './model';

/**
 * A write-only secret: whether it is set and when, with Replace and Clear. A value is never sent back by the server,
 * and the field is cleared as soon as it is saved.
 */
export function SecretField({ integrationId, secret, label, onChanged }: {
  integrationId: number;
  secret: IntegrationSecretView;
  label: string;
  onChanged: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const save = useAction(async () => {
    await integrationsApi.setSecret(integrationId, secret.name, value);
    setValue('');
    setOpen(false);
    onChanged();
  });
  const clear = useAction(async () => {
    await integrationsApi.clearSecret(integrationId, secret.name);
    onChanged();
  });
  const tooLong = value.length > 4096;

  return (
    <div className="ig-secret">
      <div className="ig-secret__head">
        <div className="ig-secret__text">
          <span className="ig-field-label">{label}</span>
          <span className={`small ${secret.set ? '' : 'muted'}`}>{secretLine(secret)}</span>
        </div>
        <div className="ig-secret__actions">
          <Button small variant="secondary" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {secret.set ? 'Replace' : 'Set'}
          </Button>
          {secret.set && (
            <Button small variant="ghost" busy={clear.busy} onClick={() => void clear.run()}>
              Clear
            </Button>
          )}
        </div>
      </div>
      {open && (
        <div className="ig-secret__form">
          <label className="sr-only" htmlFor={id}>
            New {label.toLowerCase()}
          </label>
          <input
            id={id}
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={value}
            placeholder={`New ${label.toLowerCase()}`}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button small variant="gold" busy={save.busy} disabled={value.length === 0 || tooLong} onClick={() => void save.run()}>
            Save
          </Button>
        </div>
      )}
      {tooLong && <Notice tone="error">At most 4096 characters.</Notice>}
      {(save.error || clear.error) && <Notice tone="error">{save.error ?? clear.error}</Notice>}
    </div>
  );
}
