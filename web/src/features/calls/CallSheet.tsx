import type { CallDetail } from '@contracts';
import { clockTime, formatPhone } from '../../lib/format';
import { Button } from '../../ui';
import { TextButton } from '../inbox/StartConversation';
import { OutcomePill } from './CallList';
import { callName, rowMeta } from './model';
import { PlayBar, playBlocked, useCallPlayer } from './PlayBar';

/**
 * The phone's call sheet (below 768 px), the body of a Sheet titled with the name: the number, "In" and the time, a large
 * round play button with a progress ring, the summary, "Handled by" and "Outcome", and Text (an SMS to the linked patient)
 * and Call back.
 */
export function CallSheet({ call, canText, onCallBack }: { call: CallDetail; canText: boolean; onCallBack: () => void }) {
  const playback = useCallPlayer(call);
  const blocked = playBlocked(call);
  const meta = rowMeta(call);
  return (
    <div className="calls-cs">
      <p className="calls-cs__line">
        {formatPhone(call.caller)} · {call.direction === 'inbound' ? 'In' : 'Out'} · {clockTime(call.started_at).toLowerCase()}
      </p>
      <PlayBar playback={playback} blocked={blocked} round />
      <p className="calls-cs__summary">{call.summary}</p>
      <dl className="calls-cs__facts">
        <div>
          <dt>Handled by</dt>
          <dd>{meta.handler}</dd>
        </div>
        <div>
          <dt>Outcome</dt>
          <dd>
            <OutcomePill call={call} />
          </dd>
        </div>
      </dl>
      <div className="calls-cs__buttons">
        {call.patient_id !== null && canText ? (
          <TextButton patientId={call.patient_id} name={callName(call)} />
        ) : (
          <Button small variant="secondary" disabled title={call.patient_id === null ? 'No patient linked' : undefined}>
            {call.patient_id === null ? 'No patient linked' : 'Text'}
          </Button>
        )}
        <Button onClick={onCallBack}>Call back</Button>
      </div>
    </div>
  );
}
