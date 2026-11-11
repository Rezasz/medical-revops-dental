import { LABEL_COLORS, type LabelColor } from '@contracts';
import { useState } from 'react';
import { Button, Card, Empty, Field, Notice, Spinner, useAction } from '../../ui';
import { addLabel, loadLabels, patchLabel, removeLabel, useLoad, writeErrorText, type Label } from './api';
import { KEY_PATTERN, keyFromName } from './model';

const COLOR_TEXT: Record<LabelColor, string> = { blue: 'Blue', teal: 'Teal', green: 'Green', amber: 'Amber', red: 'Red', purple: 'Purple', gray: 'Gray' };

function Dot({ color }: { color: string }) {
  return <span className={`is-dot is-dot--${color}`} aria-hidden />;
}

function ColorPicker({ label, value, onChange }: { label: string; value: LabelColor; onChange: (c: LabelColor) => void }) {
  return (
    <div className="is-colors" role="group" aria-label={label}>
      {LABEL_COLORS.map((c) => (
        <button key={c} type="button" className="is-swatch" aria-pressed={c === value} aria-label={COLOR_TEXT[c]} title={COLOR_TEXT[c]} onClick={() => onChange(c)}>
          <Dot color={c} />
        </button>
      ))}
    </div>
  );
}

function AddLabel({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [color, setColor] = useState<LabelColor>('blue');
  const add = useAction(async () => {
    try {
      await addLabel(key, name.trim(), color);
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    setName('');
    setKey('');
    setKeyEdited(false);
    onAdded();
  });
  const keyOk = KEY_PATTERN.test(key);
  return (
    <Card title={<h3>Add label</h3>}>
      <div className="is-form">
        <Field
          label="Label name"
          value={name}
          maxLength={40}
          onChange={(v) => {
            setName(v);
            if (!keyEdited) setKey(keyFromName(v));
          }}
        />
        <Field
          label="Key"
          value={key}
          maxLength={32}
          autoComplete="off"
          error={key !== '' && !keyOk ? 'Use 2 to 32 lower-case letters, digits or _, starting with a letter.' : null}
          onChange={(v) => {
            setKey(v);
            setKeyEdited(true);
          }}
        />
        <ColorPicker label="New label colour" value={color} onChange={setColor} />
      </div>
      {add.error && <Notice tone="error">{add.error}</Notice>}
      <div className="btn-row">
        <Button busy={add.busy} disabled={name.trim() === '' || !keyOk} onClick={() => void add.run()}>
          Add label
        </Button>
      </div>
    </Card>
  );
}

type Mode = 'view' | 'edit' | 'delete';

function Row({ label, onChanged }: { label: Label; onChanged: () => void }) {
  const [mode, setMode] = useState<Mode>('view');
  const [name, setName] = useState(label.name);
  const [color, setColor] = useState<LabelColor>(label.color as LabelColor);
  const save = useAction(async () => {
    const patch: { name?: string; color?: LabelColor } = {};
    if (name.trim() !== label.name) patch.name = name.trim();
    if (color !== label.color) patch.color = color;
    try {
      await patchLabel(label.id, patch);
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    setMode('view');
    onChanged();
  });
  const remove = useAction(async () => {
    try {
      await removeLabel(label.id);
    } catch (err) {
      throw new Error(writeErrorText(err));
    }
    onChanged();
  });
  const unchanged = name.trim() === label.name && color === label.color;
  return (
    <li className="is-label">
      <div className="is-label__main">
        <Dot color={label.color} />
        <strong>{label.name}</strong>
        <code className="is-key">{label.key}</code>
        {mode === 'view' && (
          <span className="is-label__actions">
            <Button
              small
              variant="secondary"
              onClick={() => {
                setName(label.name);
                setColor(label.color as LabelColor);
                save.setError(null);
                setMode('edit');
              }}
            >
              Edit
            </Button>
            <Button
              small
              variant="ghost"
              onClick={() => {
                remove.setError(null);
                setMode('delete');
              }}
            >
              Delete
            </Button>
          </span>
        )}
      </div>
      {mode === 'edit' && (
        <div className="stack">
          <Field label={`Name of ${label.name}`} hideLabel value={name} maxLength={40} onChange={setName} />
          <ColorPicker label={`${label.name} colour`} value={color} onChange={setColor} />
          {save.error && <Notice tone="error">{save.error}</Notice>}
          <div className="btn-row">
            <Button small busy={save.busy} disabled={name.trim() === '' || unchanged} onClick={() => void save.run()}>
              Save
            </Button>
            <Button small variant="ghost" onClick={() => setMode('view')}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {mode === 'delete' && (
        <div className="stack">
          <Notice tone="warn">Delete “{label.name}”? It comes off every conversation.</Notice>
          {remove.error && <Notice tone="error">{remove.error}</Notice>}
          <div className="btn-row">
            <Button small variant="danger" busy={remove.busy} onClick={() => void remove.run()}>
              Delete label
            </Button>
            <Button small variant="ghost" onClick={() => setMode('view')}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function LabelsSection() {
  const labels = useLoad(loadLabels, []);
  return (
    <div className="stack">
      {labels.error && <Notice tone="error">{labels.error}</Notice>}
      {!labels.data && !labels.error && <Spinner />}
      {labels.data && labels.data.length === 0 && <Empty>No labels yet.</Empty>}
      {labels.data && labels.data.length > 0 && (
        <Card>
          <ul className="is-labels">
            {labels.data.map((l) => (
              <Row key={`${l.id}:${l.name}:${l.color}`} label={l} onChanged={labels.reload} />
            ))}
          </ul>
        </Card>
      )}
      <AddLabel onAdded={labels.reload} />
    </div>
  );
}
