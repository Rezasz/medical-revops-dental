import type { ContentItem, ContentType } from '@contracts';
import { Clapperboard, FileText, Mail, Megaphone, Share2, Sparkles, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button, Notice } from '../../ui';
import { createRefKeeper, sendOnce } from '../inbox/model';
import { failureCode, type ContentClient } from './api';
import { CHANNEL_NAMES, cardAction, consentLine, consentOutcomeText, contentErrorText, statusPill, TYPE_LABELS, type CardActionKey } from './model';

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

/**
 * One library card: the type and AI badge, the title, a two-line blurb, the source line, the channels, the status pill
 * and one action. Approve, Request consent and Check again run here; Schedule, Edit and Open open the item's sheet.
 */
export function ItemCard({ item, client, canAct, onChange, onOpen }: { item: ContentItem; client: ContentClient; canAct: boolean; onChange: (i: ContentItem) => void; onOpen: (id: number) => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  const refs = useRef(createRefKeeper());
  const action = cardAction(item, canAct);

  const run = async (key: CardActionKey): Promise<void> => {
    if (key === 'edit' || key === 'open' || key === 'schedule') return onOpen(item.id);
    setBusy(true);
    setNote(null);
    try {
      if (key === 'approve') onChange(await client.approve(item.id, item.version));
      else if (key === 'check_again') {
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
      {note && <Notice tone={note.tone}>{note.text}</Notice>}
      <div className="ct-card__foot">
        <Button small variant={action.key === 'approve' ? 'primary' : 'secondary'} busy={busy} onClick={() => void run(action.key)}>
          {action.label}
        </Button>
      </div>
    </article>
  );
}
