import type { InventoryLink, InventoryListingDetail, InventoryPhoto } from '@contracts';
import { ChevronLeft, ChevronRight, ExternalLink, FileText, Map as MapIcon, MapPin, MessageCircle, Phone, PlayCircle, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type UIEvent } from 'react';
import { api, errorMessage } from '../../lib/api';
import { Card, Notice, Spinner, Tag } from '../../ui';
import './inventory.css';
import {
  SEGMENT_LABELS,
  SEGMENT_TONES,
  factRows,
  linkName,
  mapUrl,
  paymentSplit,
  placeLine,
  portalName,
  priceLine,
  specLine,
  stageLabel,
  telUrl,
  whatsappUrl,
} from './listing';

/** Swipeable photos; the arrows are for a mouse. `start` scrolls to that photo on first paint. */
function Strip({ photos, start = 0, onAt, onOpen, onError, className }: {
  photos: InventoryPhoto[];
  start?: number;
  onAt: (i: number) => void;
  onOpen?: (i: number) => void;
  onError: () => void;
  className: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && start) el.scrollLeft = start * el.clientWidth;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    onAt(Math.min(photos.length - 1, Math.round(el.scrollLeft / Math.max(1, el.clientWidth))));
  };
  const step = (dir: 1 | -1) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth, behavior: 'smooth' });
  return (
    <>
      <div ref={ref} className={`${className}__strip`} onScroll={onScroll} tabIndex={0} aria-label="Photos">
        {photos.map((p, i) => {
          const img = (
            // Signed links on the inventory server; no referrer needed to fetch them.
            <img src={p.url} alt={p.kind === 'floor_plan' ? 'Floor plan' : `Photo ${i + 1}`} loading={i < 2 ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer" onError={onError} />
          );
          return onOpen ? (
            <button key={p.url} type="button" className={`${className}__slide`} onClick={() => onOpen(i)} aria-label={`Photo ${i + 1} of ${photos.length}, full screen`}>
              {img}
            </button>
          ) : (
            <div key={p.url} className={`${className}__slide`}>
              {img}
            </div>
          );
        })}
      </div>
      {photos.length > 1 && (
        <>
          <button type="button" className="gallery__arrow gallery__arrow--prev" aria-label="Previous photo" onClick={() => step(-1)}>
            <ChevronLeft size={22} aria-hidden />
          </button>
          <button type="button" className="gallery__arrow gallery__arrow--next" aria-label="Next photo" onClick={() => step(1)}>
            <ChevronRight size={22} aria-hidden />
          </button>
        </>
      )}
    </>
  );
}

function Gallery({ photos }: { photos: InventoryPhoto[] }) {
  const [at, setAt] = useState(0);
  const [full, setFull] = useState<number | null>(null);
  const [fullAt, setFullAt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (full === null) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFull(null);
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [full]);

  const kind = (i: number) => (photos[i]?.kind === 'floor_plan' ? ' · Floor plan' : '');
  return (
    <>
      <div className="gallery">
        <Strip photos={photos} className="gallery" onAt={setAt} onOpen={(i) => {
            setFullAt(i);
            setFull(i);
          }} onError={() => setFailed(true)} />
        <span className="gallery__count" aria-live="polite">
          {at + 1} / {photos.length}
          {kind(at)}
        </span>
      </div>
      {/* The links are signed for an hour; a page left open longer needs fresh ones. */}
      {failed && <Notice tone="warn">Some photos did not load. Reload the page to fetch them again.</Notice>}
      {full !== null && (
        <div className="viewer" role="dialog" aria-modal="true" aria-label="Photos, full screen">
          <Strip photos={photos} start={full} className="viewer" onAt={setFullAt} onError={() => setFailed(true)} />
          <span className="viewer__count">
            {fullAt + 1} / {photos.length}
            {kind(fullAt)}
          </span>
          <button type="button" className="viewer__close" aria-label="Close" onClick={() => setFull(null)} autoFocus>
            <X size={24} aria-hidden />
          </button>
        </div>
      )}
    </>
  );
}

function LinkList({ links, word, icon: Icon }: { links: InventoryLink[]; word: string; icon: typeof FileText }) {
  return links.map((l, i) => (
    <a key={l.url} className="listing-doc" href={l.url} target="_blank" rel="noopener noreferrer">
      <Icon size={20} aria-hidden />
      <span dir="auto">{linkName(l, i, links.length, word)}</span>
      <ExternalLink size={14} aria-hidden />
    </a>
  ));
}

function Description({ text }: { text: string }) {
  const long = text.length > 600;
  const [open, setOpen] = useState(!long);
  return (
    <>
      <p className={`listing-desc ${open ? '' : 'listing-desc--clamped'}`} dir="auto">
        {text}
      </p>
      {long && (
        <button type="button" className="btn btn--ghost btn--small" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </>
  );
}

function Detail({ listing: l }: { listing: InventoryListingDetail }) {
  const place = placeLine(l);
  const spec = [l.property_type, specLine(l)].filter(Boolean).join(' · ');
  const map = mapUrl(l);
  const split = paymentSplit(l);
  const facts = factRows(l);
  const tel = telUrl(l.agent?.phone ?? null);
  const wa = whatsappUrl(l.agent?.whatsapp ?? null);

  return (
    <div className="stack listing-detail">
      {l.photos.length > 0 && <Gallery photos={l.photos} />}

      <Card className="listing-card">
        <div className="listing-card__top">
          <span className="listing-card__price">{priceLine(l)}</span>
          {l.segment && <Tag tone={SEGMENT_TONES[l.segment]}>{SEGMENT_LABELS[l.segment]}</Tag>}
        </div>
        {l.title && (
          <h2 className="listing-detail__title" dir="auto">
            {l.title}
          </h2>
        )}
        {spec && <div className="listing-card__line">{spec}</div>}
        {place && (
          <div className="listing-card__line listing-card__place">
            <MapPin size={14} aria-hidden />
            {place}
          </div>
        )}
        {(map || l.url) && (
          <div className="listing-detail__links">
            {map && (
              <a href={map} target="_blank" rel="noopener noreferrer">
                <MapIcon size={14} aria-hidden />
                Map
              </a>
            )}
            {l.url && (
              <a href={l.url} target="_blank" rel="noopener noreferrer">
                View on {portalName(l.url)}
                <ExternalLink size={14} aria-hidden />
              </a>
            )}
          </div>
        )}
      </Card>

      {(l.brochures.length > 0 || l.videos.length > 0) && (
        <Card title="Brochures and videos">
          <div className="listing-docs">
            <LinkList links={l.brochures} word="Brochure" icon={FileText} />
            <LinkList links={l.videos} word="Video" icon={PlayCircle} />
          </div>
        </Card>
      )}

      {facts.length > 0 && (
        <Card title="Details">
          <dl className="facts">
            {facts.map(([k, v]) => (
              <div key={k} className="facts__row">
                <dt>{k}</dt>
                <dd dir="auto">{v}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}

      {(split || l.installments.length > 0) && (
        <Card title="Payment plan">
          {split && <p className="listing-card__line">{split}</p>}
          {l.installments.length > 0 && (
            <ol className="installments">
              {l.installments.map((i, n) => (
                <li key={n}>
                  <strong>{i.pct !== null ? `${Math.round(i.pct)}%` : '—'}</strong>
                  <span>{[stageLabel(i.stage), i.description].filter(Boolean).join(' · ')}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}

      {l.description && (
        <Card title="Description">
          <Description text={l.description} />
        </Card>
      )}

      {l.amenities.length > 0 && (
        <Card title="Amenities">
          <div className="tags">
            {l.amenities.map((a) => (
              <Tag key={a}>{a}</Tag>
            ))}
          </div>
        </Card>
      )}

      {l.agent?.name && (
        <Card title="Listing agent">
          <div className="listing-agent">
            <span className="listing-agent__name" dir="auto">
              {l.agent.name}
            </span>
            <div className="btn-row">
              {tel && (
                <a className="btn btn--secondary btn--small" href={tel}>
                  <Phone size={16} aria-hidden />
                  Call
                </a>
              )}
              {wa && (
                <a className="btn btn--secondary btn--small" href={wa} target="_blank" rel="noopener noreferrer">
                  <MessageCircle size={16} aria-hidden />
                  WhatsApp
                </a>
              )}
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

export function ListingDetailPage({ id }: { id: string }) {
  const [state, setState] = useState<{ id: string; listing: InventoryListingDetail | null; error: string | null }>({ id, listing: null, error: null });
  useEffect(() => {
    let live = true;
    setState({ id, listing: null, error: null });
    api('GET /api/inventory/:id', { params: { id } }).then(
      (listing) => live && setState({ id, listing, error: null }),
      (err: unknown) => live && setState({ id, listing: null, error: errorMessage(err) }),
    );
    return () => {
      live = false;
    };
  }, [id]);
  if (state.error) return <Notice tone="error">{state.error}</Notice>;
  if (!state.listing || state.id !== id) return <Spinner />;
  return <Detail listing={state.listing} />;
}
