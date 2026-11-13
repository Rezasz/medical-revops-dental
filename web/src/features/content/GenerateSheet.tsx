import { CONTENT_TYPES, SEO_TAGS, type ContentChannel, type ContentItem, type ContentTone, type ContentType, type QuotableReview, type SeoTag } from '@contracts';
import { useEffect, useId, useState } from 'react';
import { Button, Chip, Field, Notice, Segmented, Sheet, Spinner, Toggle } from '../../ui';
import { failureCode, type ContentClient } from './api';
import { channelOptions, channelsFor, contentErrorText, LIMITS, TAG_LABELS, TONE_OPTIONS, toggleChannel, toggleTag, TYPE_LABELS } from './model';

/** The 5★ reviews with a quotable excerpt: the words only, never who wrote them. Loaded when the switch is first turned on. */
function QuotablePicker({ client, value, onPick }: { client: ContentClient; value: number | null; onPick: (id: number | null) => void }) {
  const [reviews, setReviews] = useState<QuotableReview[] | null>(null);
  const [failed, setFailed] = useState(false);
  const group = useId();

  useEffect(() => {
    let alive = true;
    client.quotable().then(
      (rows) => alive && setReviews(rows),
      (err: unknown) => {
        console.warn('content quotable reviews failed', failureCode(err));
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [client]);

  if (reviews === null) return failed ? <Notice tone="error">The reviews could not load.</Notice> : <Spinner />;
  if (reviews.length === 0) return <p className="small muted">No 5★ review has words that can be quoted yet.</p>;
  return (
    <div className="ct-quotes" role="radiogroup" aria-label="Quotable reviews">
      {reviews.map((r) => (
        <label key={r.id} className={`ct-quote ${value === r.id ? 'ct-quote--on' : ''}`}>
          <input type="radio" name={group} checked={value === r.id} onChange={() => onPick(r.id)} />
          <span>
            <span className="ct-quote__words" dir="auto">
              “{r.excerpt}”
            </span>
            <span className="small muted">— A {r.platform_name} review ★★★★★</span>
          </span>
        </label>
      ))}
    </div>
  );
}

function GenerateBody({ prefill, client, onGenerated }: { prefill: { type: ContentType; tags: SeoTag[] }; client: ContentClient; onGenerated: (i: ContentItem) => void }) {
  const [type, setType] = useState<ContentType>(prefill.type);
  const [brief, setBrief] = useState('');
  const [tone, setTone] = useState<ContentTone>('warm');
  const [channels, setChannels] = useState<ContentChannel[]>(channelsFor(prefill.type, []));
  const [tags, setTags] = useState<SeoTag[]>(prefill.tags);
  const [fromReview, setFromReview] = useState(false);
  const [reviewId, setReviewId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changeType = (t: ContentType): void => {
    setType(t);
    setChannels((c) => channelsFor(t, c));
  };
  const ready = brief.trim().length > 0 && brief.length <= LIMITS.brief && channels.length > 0 && (!fromReview || reviewId !== null);

  const generate = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onGenerated(await client.generate({ type, brief: brief.trim(), tone, channels, tags, from_review_id: fromReview ? reviewId : null }));
    } catch (err) {
      console.warn('content generate failed', failureCode(err));
      setError(contentErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ct-sheet">
      <div className="ct-fieldset">
        <span className="field__label">Type</span>
        <div className="ct-seg">
          <Segmented label="Type" value={type} onChange={changeType} options={CONTENT_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] }))} />
        </div>
      </div>
      <Field
        label="Brief"
        multiline
        rows={3}
        value={brief}
        maxLength={LIMITS.brief}
        dir="auto"
        placeholder="What should it be about? For example: why a 6-month cleaning matters."
        hint={`${brief.length} / ${LIMITS.brief}. No patient's name or story: content is general, never about one person.`}
        onChange={setBrief}
      />
      <div className="ct-fieldset">
        <span className="field__label">Tone</span>
        <Segmented label="Tone" value={tone} onChange={setTone} options={[...TONE_OPTIONS]} />
      </div>
      <fieldset className="ct-fieldset">
        <legend className="field__label">Channels</legend>
        <div className="ct-chips">
          {channelOptions(type).map((o) => (
            <Chip key={o.value} selected={channels.includes(o.value)} onClick={() => setChannels((c) => toggleChannel(c, o.value))}>
              {o.label}
            </Chip>
          ))}
        </div>
      </fieldset>
      <fieldset className="ct-fieldset">
        <legend className="field__label">Search tags</legend>
        <div className="ct-chips">
          {SEO_TAGS.map((t) => (
            <Chip key={t} selected={tags.includes(t)} onClick={() => setTags((x) => toggleTag(x, t))}>
              {TAG_LABELS[t]}
            </Chip>
          ))}
        </div>
      </fieldset>
      <section className="ct-fieldset" aria-label="From a 5★ review">
        <Toggle checked={fromReview} onChange={setFromReview} label="From a 5★ review" />
        {fromReview && (
          <>
            <p className="small muted">The quote is copied word for word, without the reviewer's name. The AI writes only the caption around it.</p>
            <QuotablePicker client={client} value={reviewId} onPick={setReviewId} />
          </>
        )}
      </section>
      <p className="small muted">The draft is checked for prices, promises about coverage or results, and patient names, and waits in the library for a staff member to approve it.</p>
      {error && <Notice tone="error">{error}</Notice>}
      <Button block disabled={!ready} busy={busy} onClick={() => void generate()}>
        Generate
      </Button>
    </div>
  );
}

/** Generate content (plan FD-75 "GenerateSheet"), prefilled from `?generate=<type>&tags=<tag>`; the draft opens in its own sheet. */
export function GenerateSheet({ prefill, client, onClose, onGenerated }: { prefill: { type: ContentType; tags: SeoTag[] } | null; client: ContentClient; onClose: () => void; onGenerated: (i: ContentItem) => void }) {
  return (
    <Sheet open={prefill !== null} title="Generate content" onClose={onClose}>
      {prefill !== null && <GenerateBody key={`${prefill.type}:${prefill.tags.join()}`} prefill={prefill} client={client} onGenerated={onGenerated} />}
    </Sheet>
  );
}
