import type { CallDetail as CallDetailData } from '@contracts';
import { Check, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, navigate } from '../../app/router';
import { clockTime, formatPhone } from '../../lib/format';
import { Button, Tag } from '../../ui';
import { callName, identityLabel, rowMeta } from './model';
import { PlayBar, playBlocked, useCallPlayer } from './PlayBar';
import { OutcomePill } from './CallList';

/** "(480) 555-0151 · Inbound · 8:12 am" */
export function callLine(c: CallDetailData): string {
  return `${formatPhone(c.caller)} · ${c.direction === 'inbound' ? 'Inbound' : 'Outbound'} · ${clockTime(c.started_at).toLowerCase()}`;
}

/** The detail panel: from 1100px the right column, below it the body of a Sheet (`inSheet` leaves the name to the sheet's title). */
export function CallDetail({ call, inSheet, onCallBack }: { call: CallDetailData; inSheet?: boolean; onCallBack: () => void }) {
  const playback = useCallPlayer(call);
  const blocked = playBlocked(call);
  const desk = call.handled_by === 'staff';
  const meta = rowMeta(call);
  const reading = useRef<HTMLLIElement | null>(null);
  // The turn being read stays in view.
  useEffect(() => {
    reading.current?.scrollIntoView({ block: 'nearest' });
  }, [playback.turn]);

  return (
    <article className="calls-detail" aria-label="Call detail">
      {!inSheet && (
        <header className="calls-detail__head">
          <h2>{callName(call)}</h2>
          <OutcomePill call={call} />
        </header>
      )}
      <p className="calls-detail__line">
        {callLine(call)}
        {inSheet && (
          <>
            {' '}
            <OutcomePill call={call} />
          </>
        )}
      </p>
      <div className="calls-detail__chips">
        <Tag tone={call.identity === 'verified' ? 'green' : call.identity === 'unverified' ? 'navy' : 'muted'}>{identityLabel(call.identity)}</Tag>
        <Tag tone="muted" outline>
          {meta.handler}
          {meta.duration ? ` · ${meta.duration}` : ''}
        </Tag>
      </div>

      <PlayBar playback={playback} blocked={blocked} />

      <p className="calls-detail__summary">
        <span className="muted">Summary · </span>
        {call.summary}
      </p>

      <section className="calls-detail__sec" aria-label="Transcript">
        <h3 className="calls-detail__label">Transcript</h3>
        {desk ? (
          <p className="muted small">Answered by the front desk — no transcript.</p>
        ) : call.transcript.length === 0 ? (
          <p className="muted small">No transcript for this call.</p>
        ) : (
          <ol className="calls-transcript">
            {call.transcript.map((t, i) => (
              <li key={t.id} ref={playback.turn === i ? reading : undefined} className={`calls-turn ${playback.turn === i ? 'calls-turn--now' : ''}`} aria-current={playback.turn === i ? 'true' : undefined}>
                <span className={`calls-turn__who calls-turn__who--${t.speaker}`}>{t.speaker === 'agent' ? 'Agent' : 'Caller'}</span>
                <span className="calls-turn__text" dir="auto">
                  {t.voicemail && <Tag tone="gold">Voicemail</Tag>} {t.text}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {call.actions.length > 0 && (
        <ul className="calls-actions" aria-label="Actions used">
          {call.actions.map((a, i) => (
            <li key={`${a.name}-${i}`} className={`calls-action ${a.ok ? '' : 'calls-action--failed'}`}>
              <code>@{a.name}</code>
              {a.ok ? <Check size={12} aria-label="done" /> : <X size={12} aria-label="failed" />}
            </li>
          ))}
        </ul>
      )}

      <div className="calls-detail__buttons">
        <Button onClick={onCallBack}>Call back</Button>
        <Button variant="secondary" disabled={call.patient_id === null} title={call.patient_id === null ? 'No patient linked' : undefined} onClick={() => navigate(`/patients?open=${encodeURIComponent(call.patient_id ?? '')}`)}>
          View contact
        </Button>
        <Link to={`/inbox/${call.conversation_id}`} className="btn btn--secondary">
          Open thread
        </Link>
      </div>
    </article>
  );
}
