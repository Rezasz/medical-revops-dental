import type { SurveySettings } from '@contracts';
import { Star } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Button, Notice, SettingRow, Select, Spinner, Toggle, useAction } from '../../ui';
import { answeredLine, delayOptionsFor } from './survey-model';
import './settings.css';

interface Loaded {
  settings: SurveySettings;
  preview: { en: string; es: string };
  answered_30d: number;
}

/**
 * The satisfaction survey (admins): a switch, how long after a resolution the question goes, the two fixed texts as
 * read-only previews and the answers of the last 30 days. It saves the way "Never answer" does: edit, then Save.
 */
export function SurveyCard() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [delay, setDelay] = useState(60);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    api('GET /api/survey/settings').then(
      (res) => {
        if (!alive) return;
        setLoaded(res);
        setEnabled(res.settings.enabled);
        setDelay(res.settings.delay_minutes);
      },
      (err: unknown) => {
        if (alive) setLoadError(errorMessage(err));
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  const save = useAction(async () => {
    setSaved(false);
    const res = await api('PUT /api/survey/settings', { body: { enabled, delay_minutes: delay } });
    setLoaded((l) => (l === null ? l : { ...l, settings: res.settings }));
    setEnabled(res.settings.enabled);
    setDelay(res.settings.delay_minutes);
    setSaved(true);
  });

  if (loadError !== null) {
    return (
      <SettingRow icon={Star} tone="gold" title="Satisfaction survey">
        <Notice tone="error">{loadError}</Notice>
      </SettingRow>
    );
  }
  if (loaded === null) {
    return (
      <SettingRow icon={Star} tone="gold" title="Satisfaction survey" sub="Loading…" right={<Spinner />} />
    );
  }
  return (
    <SettingRow
      icon={Star}
      tone="gold"
      title="Satisfaction survey"
      sub={`${loaded.settings.enabled ? 'On' : 'Off'} · ${answeredLine(loaded.answered_30d)}`}
      right={<Toggle checked={enabled} onChange={(v) => { setEnabled(v); setSaved(false); }} label={<span className="sr-only">Send the satisfaction survey</span>} />}
    >
      <div className="stack">
        <Select
          label="Ask after the thread is resolved"
          value={String(delay)}
          onChange={(v) => { setDelay(Number(v)); setSaved(false); }}
          options={delayOptionsFor(delay).map((o) => ({ value: String(o.value), label: o.label }))}
        />
        <div className="field">
          <span className="field__label">English message</span>
          <p className="muted small">{loaded.preview.en}</p>
        </div>
        <div className="field">
          <span className="field__label">Spanish message</span>
          <p className="muted small">{loaded.preview.es}</p>
        </div>
        <div>
          <Button variant="gold" busy={save.busy} onClick={() => void save.run()}>
            Save
          </Button>
        </div>
        {save.error && <Notice tone="error">{save.error}</Notice>}
        {saved && <Notice tone="ok">Saved.</Notice>}
      </div>
    </SettingRow>
  );
}
