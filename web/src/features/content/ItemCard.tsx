import type { ContentItem, ContentType } from '@contracts';
import { Clapperboard, ExternalLink, FileText, Mail, Megaphone, Share2, Sparkles, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { serverNowMs } from '../../lib/clock';
import { Button, Notice } from '../../ui';
import { createRefKeeper, sendOnce } from '../inbox/model';
import '../social/social.css';
import { failureCode, type ContentClient } from './api';
import { CHANNEL_NAMES, cardAction, consentLine, consentOutcomeText, contentErrorText, isDue, postResults, statusPill, TYPE_LABELS, type CardActionKey } from './model';

export const TYPE_ICONS: Readonly<Record<ContentType, LucideIcon>> = {
  social_post: Share2,
  video_script: Clapperboard,
  blog_article: FileText,
  ad_creative: Megaphone,
  email_newsletter: Mail,
};

/** A status's pill, painted from the tokens (content.css). */
export function StatusPill({ status }: { status: ContentItem['status'] }) {
  const pill = statusPill(status);
  return <span className={`ct-pill ct-pill--${pill.tone}`}>{pill.label}</span>;
}

/** The type tag with its icon, and the AI badge for a generated item. */
export function TypeLine({ item }: { item: ContentItem }) {
  const Icon = TYPE_ICONS[item.type];
  return (
    <span className="ct-typeline">
      <span className="ct-type">
        <Icon size={13} strokeWidth={2.4} aria-hidden />
        {TYPE_LABELS[item.type]}
      </span>
      {item.ai && (
        <span className="ct-ai" title="Written with AI">
          <Sparkles size={11} strokeWidth={2.4} aria-hidden />
          AI
        </span>
      )}
    </span>
  );
}

export function ChannelChips({ item }: { item: ContentItem }) {
  return (
    <ul className="ct-channels" aria-label="Channels">
      {item.channels.map((c) => (
        <li key={c} className="ct-channel">
          {CHANNEL_NAMES[c]}
        </li>
      ))}
    </ul>
  );
}

/** Each account's result (FD-77): the network, Published with its link, Posting, Failed with its code, or Skipped. */
export function PostResults({ item }: { item: ContentItem }) {
  const rows = postResults(item);
  if (rows.length === 0) return null;
  return (
    <ul className="so-results" aria-label="Published to">
      {rows.map((r) => (
        <li key={r.network} className={`so-result so-result--${r.state}`}>
          <span className={`so-net so-net--small so-net--${r.network}`} aria-hidden>
            {r.label[0]}
          </span>
          <span className="so-result__name">{r.label}</span>
          <span className="so-result__text">{r.text}</span>
          {r.url !== null && (
            <a className="so-result__link" href={r.url} target="_blank" rel="noopener noreferrer">
              View post <ExternalLink size={12} aria-hidden />
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What Publish now says once it answered: the item went out, or some account did not take it. */
export function publishedText(item: ContentItem): { tone: 'ok' | 'warn'; text: string } {
  return item.status === 'published' ? { tone: 'ok', text: 'Published.' } : { tone: 'warn', text: 'Not every account took it yet. Each one is listed below.' };
}

/** Publish now's refusals that moved the item (consent gone, or a hit found before posting): read it again. */
export const PUBLISH_MOVED: readonly string[] = ['consent_missing', 'content_unsafe'];

/**
 * One library card: the type and AI badge, the title, a two-line blurb, the source line, the channels, the status pill
 * and one action. Approve, Request consent and Check again run here; Schedule, Edit and Open open the item's sheet.
 */
export function ItemCard({ item, client, canAct, onChange, onOpen }: { item: ContentItem; client: ContentClient; canAct: boolean; onChange: (i: ContentItem) => void; onOpen: (id: number) => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const refs = useRef(createRefKeeper());
  const nowMs = serverNowMs();
  const action = cardAction(item, canAct, nowMs);
  const due = isDue(item, nowMs);

  const run = async (key: CardActionKey): Promise<void> => {
    if (key === 'edit' || key === 'open' || key === 'schedule') return onOpen(item.id);
    setBusy(true);
    setNote(null);
    try {
      if (key === 'approve') onChange(await client.approve(item.id, item.version));
      else if (key === 'publish_now') {
        const next = await client.publishNow(item.id);
        onChange(next);
        setNote(publishedText(next));
      } else if (key === 'check_again') {
        const next = await client.consentCheck(item.id);
        onChange(next);
        if (next.status === 'needs_consent') setNote({ tone: 'warn', text: 'No signed photo consent yet.' });
      } else {
        const res = await sendOnce(refs.current, { body: `consent:${item.id}`, subject: null }, (ref) => client.requestConsent(item.id, ref));
        onChange(res.item);
        setNote({ tone: res.outcome === 'sent' ? 'ok' : 'warn', text: consentOutcomeText(res.outcome, res.reason) });
      }
    } catch (err) {
      console.warn('content action failed', key, failureCode(err));
      setNote({ tone: 'error', text: contentErrorText(err) });
      // A refusal at publish time moved the item (to needs consent, or back to drafting): show where it is now.
      if (key === 'publish_now' && PUBLISH_MOVED.includes(failureCode(err))) {
        client.get(item.id).then(onChange, (e: unknown) => console.warn('content item failed to load', failureCode(e)));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="ct-card" aria-label={`${TYPE_LABELS[item.type]}: ${item.title}`}>
      <header className="ct-card__head">
        <TypeLine item={item} />
        <StatusPill status={item.status} />
      </header>
      <button type="button" className="ct-card__open" onClick={() => onOpen(item.id)}>
        <h3 className="ct-card__title" dir="auto">
          {item.title}
        </h3>
        <p className="ct-card__blurb" dir="auto">
          {item.body}
        </p>
      </button>
      <p className="ct-card__source small muted">{item.source_label}</p>
      {item.featured !== null && <p className={`ct-consent ct-consent--${item.featured.consent}`}>{consentLine(item.featured)}</p>}
      <ChannelChips item={item} />
      <PostResults item={item} />
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className="ct-card__foot">
        {due && <span className="so-due">Due ·</span>}
        <Button small variant={action.key === 'approve' || action.key === 'publish_now' ? 'primary' : 'secondary'} busy={busy} onClick={() => void run(action.key)}>
          {action.label}
        </Button>
      </div>
    </article>
  );
}
