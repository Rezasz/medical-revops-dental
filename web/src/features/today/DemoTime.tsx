import type { DemoJump, TodayResponse } from '@contracts';
import { useState } from 'react';
import { Link } from '../../app/router';
import { api } from '../../lib/api';
import { Button, Notice } from '../../ui';
import { workflowPath } from '../workflows/api';
import { demoStrip, jumpError, jumpNotice } from './model';

/**
 * The demo clock (admins, fictional data): the practice time now, a jump to 07:00 on the next open day or a day ahead,
 * and the way to Play the night. The jump moves the server's clock and the mocks', and the page reads again at once.
 */
export function DemoTime({ demo, now, onChanged }: { demo: TodayResponse['demo']; now: string; onChanged: () => Promise<void> }) {
  const [moving, setMoving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'warn' | 'error'; text: string } | null>(null);
  if (!demo.fictional || !demo.can_control) return null;

  const jump = async (body: DemoJump) => {
    setMoving(true);
    setNotice(null);
    try {
      const res = await api('POST /api/demo/time', { body });
      const text = jumpNotice(res.mocks);
      if (text) setNotice({ tone: 'warn', text });
    } catch (err) {
      setNotice({ tone: 'error', text: jumpError(err) });
    }
    try {
      await onChanged();
    } finally {
      setMoving(false);
    }
  };
  const off = moving || demo.night_running;
  return (
    <div className="today-demo">
      <div className="today-demo__bar" aria-busy={moving}>
        <span className="today-demo__time">{moving ? 'Moving time…' : demoStrip(now)}</span>
        <span className="today-demo__actions">
          <Button small variant="secondary" disabled={off} onClick={() => void jump({ to: 'next_0700' })}>
            Jump to 7:00
          </Button>
          <Button small variant="secondary" disabled={off} onClick={() => void jump({ days: 1 })}>
            +1 day
          </Button>
          <Link to={workflowPath('recall')} className="today-demo__night">
            Play the night →
          </Link>
        </span>
      </div>
      {demo.night_running && <p className="today-demo__hint muted small">A night is playing; time stays where it is until it finishes.</p>}
      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
    </div>
  );
}
