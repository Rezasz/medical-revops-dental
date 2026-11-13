import type { ChatTrigger, SitePageSummary, SiteTheme } from '@contracts';
import { Sparkles } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Button, Toggle } from '../../../ui';
import { StatusChip } from '../../workflows/WorkflowCard';
import { monthParts, triggerLine } from '../m5a';

/** The site's colours are stored as #rrggbb; anything else never reaches a style. */
const HEX = /^#[0-9a-f]{6}$/i;

/** The bubble's two colours as custom properties; with no theme, or none valid, the app's own accent shows. */
export function bubbleStyle(theme: SiteTheme | null): CSSProperties {
  const style: Record<string, string> = {};
  if (theme !== null && HEX.test(theme.primary)) style['--chat-primary'] = theme.primary;
  if (theme !== null && HEX.test(theme.accent)) style['--chat-accent'] = theme.accent;
  return style as CSSProperties;
}

/** Whether the trigger's page is known not to be live: the site's pages were read, and this one is not among the published. */
export const pageGone = (t: ChatTrigger, pages: SitePageSummary[]): boolean =>
  t.page !== null && pages.length > 0 && !pages.some((p) => p.id === t.page?.id && p.state !== 'unpublished');

/**
 * A live-chat trigger's card (design 06): the visitor's view of its message in the practice's own colours, its name and
 * switch (a status for staff), the page it shows on, when and after how long, and the month's chats and bookings.
 */
export function TriggerCard({ trigger: t, theme, pages, admin, busy, onEdit, onToggle, onDelete }: {
  trigger: ChatTrigger;
  theme: SiteTheme | null;
  pages: SitePageSummary[];
  admin: boolean;
  busy: boolean;
  onEdit: (t: ChatTrigger) => void;
  onToggle: (t: ChatTrigger, enabled: boolean) => void;
  onDelete: (t: ChatTrigger) => void;
}) {
  const month = monthParts(t);
  return (
    <li className={`chat-card${t.enabled ? '' : ' chat-card--off'}`}>
      <div className="chat-teaser" style={bubbleStyle(theme)} aria-hidden>
        <span className="chat-teaser__mark">
          <Sparkles size={14} />
        </span>
        <p className="chat-teaser__bubble" dir="auto">
          {t.message}
        </p>
      </div>
      <div className="chat-card__head">
        <h3 className="chat-card__name" dir="auto">
          {t.name}
        </h3>
        {admin ? (
          <Toggle checked={t.enabled} disabled={busy} onChange={(v) => onToggle(t, v)} label={<span className="sr-only">{`${t.name} is ${t.enabled ? 'on' : 'off'}`}</span>} />
        ) : (
          <StatusChip status={t.enabled ? 'on' : 'off'} />
        )}
      </div>
      <p className="chat-card__path">
        {t.page === null ? 'Every page' : <span className="chat-card__mono">{t.page.path}</span>}
        {pageGone(t, pages) && <span className="chat-card__gone"> · page not published</span>}
      </p>
      <p className="chat-card__line">{triggerLine(t)}</p>
      <p className="chat-card__month">
        {`${month.started} · `}
        <span className="chat-card__booked">{month.booked}</span>
        {' this month'}
      </p>
      {admin && (
        <div className="chat-card__actions">
          <Button variant="secondary" small onClick={() => onEdit(t)}>
            Edit
          </Button>
          <Button variant="ghost" small onClick={() => onDelete(t)}>
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}
