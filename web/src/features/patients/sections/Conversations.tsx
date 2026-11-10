import type { PatientConversationItem } from '@contracts';
import { Link } from '../../../app/router';
import { api } from '../../../lib/api';
import { CHANNEL_LABELS, shortTime, type Tone } from '../../../lib/format';
import { Tag } from '../../../ui';
import { SectionCard, useSection } from './Section';

const loadConversations = (id: string) => api('GET /api/patients/:id/conversations', { params: { id } }).then((r) => r.conversations);

// A Record, so a new status fails the typecheck here until it reads.
const STATUS: Record<PatientConversationItem['status'], { text: string; tone: Tone }> = {
  open: { text: 'Open', tone: 'navy' },
  snoozed: { text: 'Snoozed', tone: 'gold' },
  resolved: { text: 'Resolved', tone: 'muted' },
};

/** Each row links to its thread in the inbox. The server sends them latest first. */
export function Conversations({ patientId }: { patientId: string }) {
  const { state, reload } = useSection(patientId, loadConversations);
  return (
    <SectionCard title="Conversations" state={state} reload={reload} isEmpty={(d) => d.length === 0} empty="No conversations yet.">
      {(items) => (
        <ul className="prows">
          {items.map((c) => (
            <li key={c.id} className="prow prow--two">
              <Link to={`/inbox/${c.id}`} className="prow__what">
                <strong>{CHANNEL_LABELS[c.channel]}</strong>
                <span className="muted small">Last activity {shortTime(c.last_activity_at)}</span>
              </Link>
              <Tag tone={STATUS[c.status].tone}>{STATUS[c.status].text}</Tag>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
