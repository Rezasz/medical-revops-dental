import type { AutomationView } from '@contracts';
import { CalendarOff, Film, Layers, Lightbulb, Star, Zap, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { serverNowMs } from '../../lib/clock';
import { Button, Empty, Notice, Spinner, Tag, Toast, Toggle } from '../../ui';
import { failureCode } from './api';
import { calendarClient, type CalendarClient } from './calendar-api';
import { automationErrorText, automationLine, AUTOMATIONS_FOOTER, errorTag, runResultText } from './calendar-model';
import './content.css';
import './calendar.css';

const ICONS: Readonly<Record<string, LucideIcon>> = {
  review_to_post: Star,
  blog_to_series: Layers,
  weekly_tip: Lightbulb,
  closure_notice: CalendarOff,
  consent_reel: Film,
};

function Row({ automation, admin, client, onChange, onSaid }: { automation: AutomationView; admin: boolean; client: CalendarClient; onChange: (a: AutomationView) => void; onSaid: (words: string) => void }) {
  const [busy, setBusy] = useState<'switch' | 'run' | null>(null);
  const Icon = ICONS[automation.key] ?? Zap;
  const tag = errorTag(automation.last_error);

  const switchTo = async (enabled: boolean): Promise<void> => {
    setBusy('switch');
    try {
      onChange(await client.switchTo(automation.key, enabled));
    } catch (err) {
      console.warn('content automation switch failed', failureCode(err));
      onSaid(automationErrorText(err));
    } finally {
      setBusy(null);
    }
  };
  const run = async (): Promise<void> => {
    setBusy('run');
    try {
      const done = await client.runNow(automation.key);
      onChange(done.automation);
      onSaid(runResultText(done.made));
    } catch (err) {
      console.warn('content automation run failed', failureCode(err));
      onSaid(automationErrorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="auto-row">
      <span className="auto-row__icon" aria-hidden>
        <Icon size={20} />
      </span>
      <div className="auto-row__text">
        <strong className="auto-row__label">{automation.label}</strong>
        <span className="muted small">{automation.trigger}</span>
        <span className="muted small">{automationLine(automation, serverNowMs())}</span>
        {tag !== null && (
          <span className="auto-row__error">
            <Tag tone="orange">{tag}</Tag>
          </span>
        )}
      </div>
      <div className="auto-row__controls">
        {admin ? (
          <>
            <Toggle checked={automation.enabled} disabled={busy !== null} label={automation.enabled ? 'On' : 'Off'} onChange={(v) => void switchTo(v)} />
            <Button variant="ghost" small busy={busy === 'run'} disabled={!automation.enabled || busy !== null} onClick={() => void run()}>
              Run now
            </Button>
          </>
        ) : (
          <Tag tone={automation.enabled ? 'green' : 'muted'}>{automation.enabled ? 'On' : 'Off'}</Tag>
        )}
      </div>
    </li>
  );
}

/**
 * The Automations tab (plan FD-76 "Web", spec §6.9): one row per automation, in the server's order. Admins switch each
 * on or off and press Run now; staff see the same rows read-only. An automation only ever makes drafts.
 */
export function Automations({ client = calendarClient }: { client?: CalendarClient }) {
  const { me } = useSession();
  const admin = me !== null && navRoleOf(me.user) === 'admin';
  const [rows, setRows] = useState<AutomationView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    client.automations().then(
      (list) => alive && setRows(list),
      (err: unknown) => {
        console.warn('content automations failed', failureCode(err));
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [client]);

  const replace = (a: AutomationView): void => setRows((list) => list?.map((x) => (x.key === a.key ? a : x)) ?? list);

  return (
    <div className="auto">
      {rows === null ? (
        failed ? <Notice tone="error">The automations could not load.</Notice> : <Spinner />
      ) : rows.length === 0 ? (
        <Empty>No automations.</Empty>
      ) : (
        <ul className="auto-list">
          {rows.map((a) => (
            <Row key={a.key} automation={a} admin={admin} client={client} onChange={replace} onSaid={setToast} />
          ))}
        </ul>
      )}
      <p className="cal-foot muted small">{AUTOMATIONS_FOOTER}</p>
      {toast && <Toast onClose={() => setToast(null)}>{toast}</Toast>}
    </div>
  );
}
