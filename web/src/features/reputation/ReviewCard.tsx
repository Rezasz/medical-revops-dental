import type { PublicHitView, ReputationSummary, ReviewView } from '@contracts';
import { MoreHorizontal } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from '../../app/router';
import { Button, Notice, Tag } from '../../ui';
import { createRefKeeper, sendOnce } from '../inbox/model';
import type { ReputationClient } from './api';
import {
  CHECK_DEBOUNCE_MS,
  createLatest,
  greetNameOf,
  hitSpans,
  platformLetter,
  postErrorText,
  regenerateErrorText,
  actionErrorText,
  relativeTime,
  topicLabel,
  unsafeHits,
} from './model';

/** The check's answer for one text: the hits it found in exactly those words. */
interface Checked {
  text: string;
  hits: PublicHitView[];
}

function Stars({ rating }: { rating: number }) {
  return (
    <span className="repu-stars" role="img" aria-label={`${rating} of 5 stars`}>
      {'★★★★★'.slice(0, rating)}
      <span className="repu-stars__off">{'★★★★★'.slice(rating)}</span>
    </span>
  );
}

/**
 * The AI-drafted reply: an editable box whose words go to `POST /api/reviews/check` 400 ms after the last keystroke and
 * nowhere else until a post. A hit is underlined in place (a mirror under the transparent textarea) and named by a chip.
 * Post is off while there are hits, while a check is pending and while a post is in flight.
 */
function ReplyBox({ review, client, canAct, onChange, onFollowUp }: { review: ReviewView; client: ReputationClient; canAct: boolean; onChange: (r: ReviewView) => void; onFollowUp: () => void }) {
  const [text, setText] = useState(review.draft?.body ?? '');
  const [checked, setChecked] = useState<Checked | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState<'post' | 'regenerate' | 'dismiss' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(createLatest());
  const refs = useRef(createRefKeeper());
  const area = useRef<HTMLTextAreaElement>(null);
  const greet = greetNameOf(review.author);

  useEffect(() => {
    setCheckFailed(false);
    if (text.trim() === '') {
      // Nothing to check; an older answer still in flight is dropped all the same.
      latest.current.accept(latest.current.issue());
      setChecked({ text, hits: [] });
      return;
    }
    const seq = latest.current.issue();
    const timer = setTimeout(() => {
      client.check(text, greet).then(
        (hits) => {
          if (latest.current.accept(seq)) setChecked({ text, hits });
        },
        () => {
          if (latest.current.accept(seq)) setCheckFailed(true);
        },
      );
    }, CHECK_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, round, client, greet]);

  // The box grows with its words, so the mirror under it never has to scroll.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);

  const pending = checked === null || checked.text !== text;
  const hits = checked?.hits ?? [];
  const labels = [...new Set(hits.map((h) => h.label))];
  const empty = text.trim() === '';
  const postOff = !canAct || empty || pending || hits.length > 0 || busy !== null;

  const post = async (): Promise<void> => {
    const body = text;
    setBusy('post');
    setError(null);
    try {
      onChange(await sendOnce(refs.current, { body, subject: null }, (ref) => client.reply(review.id, body, ref)));
    } catch (err) {
      const refused = unsafeHits(err);
      if (refused !== null) {
        // The server's own check: its hits take the box's place, as the live check's do.
        latest.current.accept(latest.current.issue());
        setChecked({ text: body, hits: refused });
      } else setError(postErrorText(err));
    } finally {
      setBusy(null);
    }
  };

  const regenerate = async (): Promise<void> => {
    setBusy('regenerate');
    setError(null);
    try {
      const next = await client.regenerate(review.id);
      onChange(next);
      setText(next.draft?.body ?? '');
      setChecked(null);
      setRound((n) => n + 1);
    } catch (err) {
      setError(regenerateErrorText(err));
    } finally {
      setBusy(null);
    }
  };

  const dismiss = async (): Promise<void> => {
    setBusy('dismiss');
    setError(null);
    try {
      onChange(await client.dismiss(review.id));
    } catch (err) {
      setError(actionErrorText(err));
    } finally {
      setBusy(null);
    }
  };

  const spans = hitSpans(text, hits);
  return (
    <div className="repu-reply">
      <div className="repu-reply__top">
        <span className="repu-reply__label">AI-drafted reply</span>
        {review.low_rating && <span className="repu-reply__low">Low rating · office manager notified</span>}
      </div>
      <div className="repu-reply__field">
        <div className="repu-reply__mirror" aria-hidden>
          {spans.map((s, i) => (s.hit ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
          {'​'}
        </div>
        <textarea
          ref={area}
          className="repu-reply__input"
          aria-label={`Reply to ${review.platform_name} review`}
          aria-invalid={hits.length > 0}
          value={text}
          maxLength={1000}
          rows={3}
          dir="auto"
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="repu-reply__status" aria-live="polite">
        {labels.length > 0 ? (
          <span className="tags">
            {labels.map((l) => (
              <Tag key={l} tone="red">
                {l}
              </Tag>
            ))}
          </span>
        ) : checkFailed ? (
          <span className="small repu-reply__fail">
            The check could not run.{' '}
            <button type="button" className="repu-link" onClick={() => setRound((n) => n + 1)}>
              Check again
            </button>
          </span>
        ) : pending && !empty ? (
          <span className="small muted">Checking…</span>
        ) : !empty ? (
          <span className="small repu-reply__ok">Passes the reply rules</span>
        ) : null}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="repu-reply__buttons">
        {canAct && (
          <Button small disabled={postOff} busy={busy === 'post'} onClick={() => void post()}>
            Post reply to {review.platform_name}
          </Button>
        )}
        <Button small variant="secondary" disabled={busy !== null} busy={busy === 'regenerate'} onClick={() => void regenerate()}>
          Regenerate
        </Button>
        {canAct && review.low_rating && (
          <Button small variant="secondary" onClick={onFollowUp}>
            Follow up privately
          </Button>
        )}
        {canAct && (
          <Button small variant="ghost" disabled={busy !== null} busy={busy === 'dismiss'} onClick={() => void dismiss()}>
            No reply needed
          </Button>
        )}
      </div>
      {!canAct && <p className="small muted">Only a named staff member can post a reply.</p>}
    </div>
  );
}

/**
 * One review: its platform chip, stars, author and time, its words and topics, then the reply box while it needs one, or
 * the reply it has. A low rating has a danger rule. On a phone the box folds under **Reply**.
 */
export function ReviewCard({
  review,
  client,
  canAct,
  phone,
  topics,
  nowMs,
  onChange,
  onFollowUp,
}: {
  review: ReviewView;
  client: ReputationClient;
  canAct: boolean;
  phone: boolean;
  topics: ReputationSummary['topics'];
  nowMs: number;
  onChange: (r: ReviewView) => void;
  onFollowUp: (r: ReviewView) => void;
}) {
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const needsReply = review.state === 'needs_reply' || review.state === 'drafted';
  // The box carries the low-rating line; a card without it, or with it folded on a phone, carries it under the head.
  const boxShown = needsReply && !(phone && !open);
  const followUp = (): void => {
    setMenu(false);
    onFollowUp(review);
  };

  return (
    <article className={`repu-card ${review.low_rating ? 'repu-card--low' : ''}`} aria-label={`${review.rating}-star ${review.platform_name} review`}>
      <header className="repu-card__head">
        <span className={`repu-plat repu-plat--${review.platform}`} aria-hidden>
          {platformLetter(review.platform_name)}
        </span>
        <div className="repu-card__who">
          <strong dir="auto">{review.author}</strong>
          <span className="small muted">
            {review.platform_name} · {relativeTime(review.posted_at, nowMs)}
          </span>
        </div>
        <div className="repu-card__side">
          <Stars rating={review.rating} />
          {needsReply ? <Tag tone="navy">Needs reply</Tag> : review.state === 'replied' ? <Tag tone="teal">Replied</Tag> : <Tag tone="muted">No reply needed</Tag>}
        </div>
        {canAct && (
          <div className="repu-menu">
            <button type="button" className="icon-btn" aria-label="More" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
              <MoreHorizontal size={18} aria-hidden />
            </button>
            {menu && (
              <div className="repu-menu__list" role="menu">
                <button type="button" role="menuitem" onClick={followUp}>
                  Follow up privately
                </button>
              </div>
            )}
          </div>
        )}
      </header>
      {review.low_rating && !boxShown && <p className="repu-card__low">Low rating · office manager notified</p>}
      <p className="repu-card__body" dir="auto">
        {review.body}
      </p>
      {review.topics.length > 0 && (
        <div className="tags repu-card__topics">
          {review.topics.map((k) => (
            <Tag key={k} tone="muted" outline>
              {topicLabel(k, topics)}
            </Tag>
          ))}
        </div>
      )}
      {review.follow_up_id !== null && (
        <Link className="repu-card__follow" to={`/inbox/${review.follow_up_id}`}>
          View private follow-up
        </Link>
      )}
      {review.reply !== null ? (
        <div className="repu-reply repu-reply--done">
          <span className="repu-reply__label">{review.reply.by === 'app' ? (review.reply.staff_name ? `Your reply · ${review.reply.staff_name}` : 'Your reply') : `Reply on ${review.platform_name}`}</span>
          <p dir="auto">{review.reply.body}</p>
        </div>
      ) : review.state === 'dismissed' ? (
        <p className="small muted">Marked as needing no reply.</p>
      ) : phone && !open ? (
        <div className="repu-card__fold">
          <Button small variant="secondary" onClick={() => setOpen(true)}>
            Reply
          </Button>
        </div>
      ) : (
        <ReplyBox review={review} client={client} canAct={canAct} onChange={onChange} onFollowUp={followUp} />
      )}
    </article>
  );
}
