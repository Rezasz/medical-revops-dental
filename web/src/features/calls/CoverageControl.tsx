import type { VoiceAgentSettings, VoiceCoverage, VoiceReadiness } from '@contracts';
import { ChevronDown } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Link } from '../../app/router';
import { Button, Notice } from '../../ui';
import { useDismiss } from '../inbox/ThreadActions';
import { callsClient, failureCode, type CallsClient } from './api';
import { COVERAGE_MODES, coveragePill } from './model';

export interface VoiceState {
  settings: VoiceAgentSettings;
  ready: VoiceReadiness;
  answering_now: boolean;
}

/**
 * The coverage pill: "Voice agent · After hours + overflow" with a dot (green and pulsing while the agent would answer
 * now, else grey). Admins open it to the five modes and Save; staff read it. With no voice channel it is amber, and
 * admins get a link to the integrations.
 */
export function CoverageControl({ voice, admin, client = callsClient, onSaved }: { voice: VoiceState; admin: boolean; client?: CallsClient; onSaved: (next: VoiceState) => void }) {
  const pill = coveragePill(voice.settings.coverage, voice.ready, voice.answering_now);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<VoiceCoverage>(voice.settings.coverage);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const name = useId();
  useDismiss(box, open, () => setOpen(false));

  const face = (
    <>
      <span className={`calls-dot calls-dot--${pill.tone}`} aria-hidden />
      <span>{pill.text}</span>
    </>
  );

  if (pill.tone === 'none') {
    return (
      <div className="calls-cover" ref={box}>
        <span className="calls-pill-btn calls-pill-btn--none">{face}</span>
        {admin && (
          <Link to="/integrations" className="calls-cover__link">
            Connect a phone line
          </Link>
        )}
      </div>
    );
  }
  if (!admin) {
    return (
      <div className="calls-cover" ref={box}>
        <span className={`calls-pill-btn calls-pill-btn--${pill.tone}`}>{face}</span>
      </div>
    );
  }

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      // The greeting is kept as it is: this control sets the mode only.
      const next = await client.saveSettings({ coverage: pick, greeting: voice.settings.greeting });
      onSaved(next);
      setOpen(false);
    } catch (err) {
      setError(failureCode(err) === 'unauthorized' ? 'Sign in again to save.' : 'The coverage could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="calls-cover" ref={box}>
      <button
        type="button"
        className={`calls-pill-btn calls-pill-btn--${pill.tone}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          setPick(voice.settings.coverage);
          setError(null);
          setOpen((v) => !v);
        }}
      >
        {face}
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <div className="calls-cover__panel" id={panelId} role="group" aria-label="When the voice agent answers">
          <div role="radiogroup" aria-label="Voice agent coverage" className="calls-cover__modes">
            {COVERAGE_MODES.map((m) => (
              <label key={m.mode} className={`calls-mode ${pick === m.mode ? 'calls-mode--on' : ''}`}>
                <input type="radio" name={name} value={m.mode} checked={pick === m.mode} onChange={() => setPick(m.mode)} />
                <span className="calls-mode__text">
                  <strong>{m.label}</strong>
                  <span className="muted small">{m.line}</span>
                </span>
              </label>
            ))}
          </div>
          {!voice.ready.llm && <Notice tone="warn">The assistant has no language model connected, so the agent cannot pick up yet.</Notice>}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="btn-row">
            <Button small variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button small busy={busy} disabled={pick === voice.settings.coverage} onClick={() => void save()}>
              Save
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
