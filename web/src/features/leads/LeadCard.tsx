import type { LeadListItem } from '@contracts';
import { User } from 'lucide-react';
import { navigate } from '../../app/router';
import { SOURCE_LABELS, STATUS_LABELS, shortTime } from '../../lib/format';
import { Avatar, CategoryTag, Card, StatusTag, Tag } from '../../ui';
import { leadPills } from './filters';
import './leads.css';

/** One lead in a list: tinted avatar, name and time, one-line preview, then the pill row. Shared with My leads. */
export function LeadCard({ lead, to, extras = true, selected = false }: {
  lead: LeadListItem;
  /** where a tap goes */
  to: string;
  /** the admin's extra pills (needs agent, AI paused, needs you, Bitrix failed) and the assigned agent */
  extras?: boolean;
  /** the lead open beside the list (desktop split view) */
  selected?: boolean;
}) {
  // "Needs agent" is already the status pill; don't repeat it.
  const pills = extras ? leadPills(lead).filter((p) => p.label !== STATUS_LABELS[lead.status]) : [];
  return (
    <Card className={`lead-card ${selected ? 'lead-card--selected' : ''}`} onClick={() => navigate(to)}>
      <div className="lead-card__head">
        <Avatar name={lead.name ?? lead.phone} size={44} category={lead.category} />
        <div className="lead-card__body">
          <div className="lead-card__line">
            <strong dir="auto" className="lead-card__name">
              {lead.name ?? lead.phone}
            </strong>
            <span className="lead-card__time">{shortTime(lead.last_message_at ?? lead.created_at)}</span>
          </div>
          {lead.last_message_text && (
            <p className="lead-card__preview muted" dir="auto">
              {lead.last_message_text}
            </p>
          )}
          <div className="tags">
            <CategoryTag category={lead.category} />
            <StatusTag status={lead.status} />
            {pills.map((p) => (
              <Tag key={p.label} tone={p.tone} title={p.title}>
                {p.label}
              </Tag>
            ))}
            <Tag outline>{SOURCE_LABELS[lead.source]}</Tag>
            {lead.demo && <Tag tone="plum">Demo</Tag>}
            {extras && lead.agent_name && (
              <Tag outline icon={User}>
                {lead.agent_name}
              </Tag>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
