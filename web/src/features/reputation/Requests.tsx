import type { ReviewLinkSettings, WorkflowSummary } from '@contracts';
import { Lock } from 'lucide-react';
import { useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { Link } from '../../app/router';
import { useSession } from '../../app/session';
import { usePolling } from '../../lib/usePolling';
import { Button, Card, Chip, Notice, Spinner, StatTile, Tag, Toggle } from '../../ui';
import { SwitchDialog } from '../workflows/SwitchDialog';
import { fetchWorkflows } from '../workflows/api';
import { requestsClient, type RequestsClient } from './api';
import { bubbleParts, linkChoices, LOW_RATING_LINE, REQUESTS_HERO, requestsErrorText, requestTiles, ROTATE_CAPTION, SAME_LINK_COPY, SAME_LINK_TITLE, statusPill, toggleLink } from './model';

const REFRESH_MS = 60_000;
const WORKFLOW_KEY = 'review_requests';

/**
 * The Requests tab (plan FD-71): review requests asked the same way of every patient. The workflow card shows whether it
 * is on, with the switch (an admin's: it opens FD-45's switch-on preview) and a link to the workflow's page; **Which
 * link** picks one to three connected platforms and whether they rotate by send order; the right column shows the
 * message as a phone bubble and three counts. Nothing here filters, scores or asks for a rating. Below 768px everything
 * stacks, the preview right after the switch.
 */
export function Requests({ client = requestsClient }: { client?: RequestsClient }) {
  const { me } = useSession();
  const admin = me !== null && navRoleOf(me.user) === 'admin';
  const view = usePolling(() => client.view(), [client], REFRESH_MS);
  const platforms = usePolling(() => client.platforms(), [client], REFRESH_MS);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [switching, setSwitching] = useState<{ workflow: WorkflowSummary; to: 'on' | 'off' } | null>(null);

  if (view.data === null) return view.error ? <Notice tone="error">Review requests could not load.</Notice> : <Spinner />;
  const v = view.data;
  const pill = statusPill(v.workflow.status);
  const on = v.workflow.status === 'on';
  const switchable = admin && (v.workflow.status === 'on' || v.workflow.status === 'off');
  const choices = linkChoices(platforms.data?.platforms ?? [], v.links);

  const saveLinks = async (next: ReviewLinkSettings | null): Promise<void> => {
    if (next === null) return;
    setSaving(true);
    setFailure(null);
    try {
      view.set(await client.saveLinks(next));
    } catch (err) {
      setFailure(requestsErrorText(err));
    } finally {
      setSaving(false);
    }
  };

  // The switch is FD-45's: its preview and token, then the status. A refused list leaves the switch where it was.
  const openSwitch = async (to: 'on' | 'off'): Promise<void> => {
    setFailure(null);
    try {
      const workflow = (await fetchWorkflows()).workflows.find((w) => w.key === WORKFLOW_KEY);
      if (workflow) setSwitching({ workflow, to });
      else setFailure('The review requests workflow could not be found.');
    } catch {
      setFailure('The workflow could not be opened. Try again.');
    }
  };

  return (
    <div className="rep">
      <section className="repu-hero" aria-label="Review requests">
        <p className="repu-hero__line">{REQUESTS_HERO}</p>
        <p className="repu-hero__sub">One message and one public link for every patient after a visit, with a private reply offered.</p>
      </section>
      {failure && <Notice tone="error">{failure}</Notice>}

      <div className="repu-req">
        <div className="repu-req__col">
          <Card className="repu-req__wf">
            <div className="repu-req__row">
              <h3 className="repu-req__title">Review requests</h3>
              <Tag tone={pill.tone === 'success' ? 'green' : 'muted'}>{pill.label}</Tag>
            </div>
            {v.workflow.banner !== null && !on && <Notice>{v.workflow.banner}</Notice>}
            <div className="repu-req__row">
              <Toggle checked={on} disabled={!switchable} onChange={(next) => void openSwitch(next ? 'on' : 'off')} label={on ? 'Sending review requests' : 'Send review requests'} />
              <Link to={`/workflows/${WORKFLOW_KEY}`} className="btn btn--secondary btn--small">
                Open workflow
              </Link>
            </div>
            {!admin && <p className="repu-req__note muted small">An admin switches this on.</p>}
          </Card>

          <Card title="Which link" className="repu-req__link">
            {choices.length === 0 ? (
              <p className="muted">Connect a review platform on the Platforms tab first.</p>
            ) : (
              <div className="repu-req__chips" role="group" aria-label="Platforms the link can point to">
                {choices.map((c) => (
                  <Chip key={c.key} selected={c.selected} disabled={!admin || saving || c.disabled} onClick={() => void saveLinks(toggleLink(v.links, c.key))}>
                    {c.name}
                  </Chip>
                ))}
              </div>
            )}
            <Toggle checked={v.links.rotate} disabled={!admin || saving} onChange={(rotate) => void saveLinks({ ...v.links, rotate })} label="Rotate platforms" />
            <p className="repu-req__note muted small">{ROTATE_CAPTION}</p>
          </Card>

          <Card className="repu-req__same">
            <div className="repu-req__same-head">
              <Lock size={18} aria-hidden />
              <h3 className="repu-req__title">{SAME_LINK_TITLE}</h3>
            </div>
            <p>{SAME_LINK_COPY}</p>
          </Card>

          <p className="repu-req__low muted small">{LOW_RATING_LINE}</p>
        </div>

        <div className="repu-req__col">
          <Card title="What patients get" className="repu-req__preview">
            <div className="repu-bubble" aria-label="Text message preview">
              {bubbleParts(v.preview.sms, null).map((part, i) =>
                part.link ? (
                  <span key={i} className="repu-bubble__link">
                    {part.text}
                  </span>
                ) : (
                  <span key={i}>{part.text}</span>
                ),
              )}
            </div>
            <p className="repu-req__note muted small">Email subject: {v.preview.email_subject}</p>
          </Card>
          <div className="repu-req__tiles">
            {requestTiles(v.stats).map((t) => (
              <StatTile key={t.label} label={t.label} value={t.text} />
            ))}
          </div>
        </div>
      </div>

      {switching && (
        <SwitchDialog
          workflow={switching.workflow}
          to={switching.to}
          onClose={() => setSwitching(null)}
          onDone={() => {
            setSwitching(null);
            void view.refresh();
          }}
        />
      )}
    </div>
  );
}
