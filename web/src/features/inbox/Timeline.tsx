import type { MediaRef, TimelineEntry } from '@contracts';
import { Cog, Phone, Workflow, type LucideIcon } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BrandMark } from '../../app/BrandMark';
import { Button } from '../../ui';
import { avatarOf, timelineRows, type AvatarSpec, type TimelineRow } from './model';

/** A reader this close to the end (px) is "at the end": new messages keep them there. */
const AT_END_PX = 80;

const ICONS: Record<'phone' | 'workflow' | 'system', LucideIcon> = { phone: Phone, workflow: Workflow, system: Cog };

function Avatar({ spec, solid }: { spec: AvatarSpec; solid?: boolean }) {
  if (spec.kind === 'brand') return <span className="ib-avatar ib-avatar--brand" aria-hidden><BrandMark size={32} /></span>;
  if (spec.kind === 'icon') {
    const Icon = ICONS[spec.icon];
    return (
      <span className="ib-avatar ib-avatar--icon" aria-hidden>
        <Icon size={16} />
      </span>
    );
  }
  return (
    <span className={`ib-avatar ${solid ? 'ib-avatar--solid' : ''}`} aria-hidden>
      {spec.text}
    </span>
  );
}

const MEDIA_KIND: Record<MediaRef['kind'], string> = { image: 'Image', audio: 'Audio', video: 'Video', document: 'File' };

/** Attachments as chips of kind and name, never fetched. */
function Media({ media }: { media: MediaRef[] | undefined }) {
  if (!media || media.length === 0) return null;
  return (
    <span className="ib-media">
      {media.map((m, i) => (
        <span key={i} className="ib-media__chip">
          {MEDIA_KIND[m.kind]}
          {m.name ? ` · ${m.name}` : ''}
        </span>
      ))}
    </span>
  );
}

/** A message's words as text: line breaks kept, nothing linkified or read as markup, direction isolated. */
function Words({ text }: { text: string | undefined }) {
  return (
    <span className="ib-words" dir="auto">
      {text ?? ''}
    </span>
  );
}

function Row({ row, title }: { row: TimelineRow; title: string }) {
  switch (row.type) {
    case 'day':
      return (
        <div className="ib-day">
          <span>{row.label}</span>
        </div>
      );
    case 'message': {
      const out = row.side === 'out';
      const { entry } = row;
      return (
        <div className={`ib-msg ${out ? 'ib-msg--out' : 'ib-msg--in'}`}>
          <Avatar spec={row.avatar} solid={out} />
          <div className="ib-msg__main">
            <div className="ib-bubble">
              {entry.subject && <strong className="ib-subject" dir="auto">{entry.subject}</strong>}
              <Words text={entry.body} />
              <Media media={entry.media} />
            </div>
            <div className="ib-caption">
              {row.who} · {row.time}
            </div>
            {row.status && <div className={`ib-caption ${row.problem ? 'ib-caption--problem' : ''}`}>{row.status}</div>}
          </div>
        </div>
      );
    }
    case 'call_turn':
      return (
        <div className="ib-msg ib-msg--in">
          <Avatar spec={avatarOf(row.entry, title)} />
          <div className="ib-msg__main">
            <div className="ib-bubble">
              <Words text={row.entry.body} />
            </div>
            <div className="ib-caption">
              {row.who} · {row.time}
            </div>
          </div>
        </div>
      );
    case 'note':
      return (
        <div className="ib-note">
          <div className="ib-card-head">
            PRIVATE NOTE · {row.who} · {row.time}
          </div>
          <Words text={row.entry.body} />
        </div>
      );
    case 'draft': {
      const state = row.entry.draft_state;
      return (
        <div className="ib-draft">
          <div className="ib-card-head">
            DRAFT · {row.who} · {state === 'sent' ? 'sent' : state === 'discarded' ? 'discarded' : 'awaiting approval'}
          </div>
          <Words text={row.entry.body} />
          <Media media={row.entry.media} />
        </div>
      );
    }
    case 'event':
      return (
        <div className="ib-event">
          <span>
            {row.entry.text} · {row.time}
          </span>
        </div>
      );
  }
}

/**
 * The thread's entries, oldest at the top, opening at the end. A reader at the end stays there as entries arrive;
 * one reading further up gets a "New messages" button instead. "Load earlier" keeps the reader's place.
 */
export function Timeline({ entries, title, now, hasEarlier, loadingEarlier, onLoadEarlier, pin }: {
  entries: TimelineEntry[];
  /** the patient's name, for their messages */
  title: string;
  now: Date;
  hasEarlier: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  /** a number that goes up when the reader's own send should bring them to the end */
  pin: number;
}) {
  const rows = useMemo(() => timelineRows(entries, title, now), [entries, title, now]);
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  // The scroll state as of the last layout, to tell a page added above from one added below.
  const seen = useRef<{ first: string | null; last: string | null; height: number; top: number } | null>(null);
  const [unseen, setUnseen] = useState(false);
  const first = entries[0]?.id ?? null;
  const last = entries.at(-1)?.id ?? null;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const before = seen.current;
    if (before === null) {
      el.scrollTop = el.scrollHeight;
    } else {
      if (before.first !== first && before.first !== null) {
        // Earlier entries arrived above: the reader's place moves down by what was added.
        el.scrollTop = before.top + (el.scrollHeight - before.height);
      }
      if (before.last !== last) {
        if (stuck.current) el.scrollTop = el.scrollHeight;
        else setUnseen(true);
      }
    }
    seen.current = { first, last, height: el.scrollHeight, top: el.scrollTop };
  }, [first, last]);

  const pinned = useRef(pin);
  useLayoutEffect(() => {
    if (pinned.current === pin) return;
    pinned.current = pin;
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stuck.current = true;
    setUnseen(false);
  }, [pin]);

  const toEnd = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    stuck.current = true;
    setUnseen(false);
  };

  return (
    <div className="ib-timeline">
      <div
        className="ib-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight <= AT_END_PX;
          if (stuck.current) setUnseen(false);
          if (seen.current) seen.current = { ...seen.current, height: el.scrollHeight, top: el.scrollTop };
        }}
      >
        {hasEarlier && (
          <div className="ib-earlier">
            <Button small variant="secondary" busy={loadingEarlier} onClick={onLoadEarlier}>
              Load earlier
            </Button>
          </div>
        )}
        <div className="ib-log" role="log" aria-live="polite" aria-label="Conversation">
          {rows.map((row) => (
            <Row key={row.key} row={row} title={title} />
          ))}
        </div>
      </div>
      {unseen && (
        <Button small className="ib-newmsg" onClick={toEnd}>
          New messages
        </Button>
      )}
    </div>
  );
}
