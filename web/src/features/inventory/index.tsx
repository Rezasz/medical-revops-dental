import type { InventoryListing, InventoryOption, InventoryOptions, InventoryPage as Page, InventoryQuery, InventorySegment, InventorySort } from '@contracts';
import { Construction, ExternalLink, House, KeyRound, LayoutGrid, MapPin, Search, SlidersHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { TopbarExtra } from '../../app/Shell';
import { Link, navigate, useSearch } from '../../app/router';
import { api, errorMessage } from '../../lib/api';
import { Button, Card, Chip, Empty, Field, Notice, Select, Spinner, Tag } from '../../ui';
import { BEDS, bedsOf, extraCount, queryFromSearch, searchFromQuery, sortsFor, withBeds, withSegment, type Beds } from './filters';
import './inventory.css';
import { SEGMENT_LABELS, SEGMENT_TONES, offplanLine, placeLine, portalName, priceLine, specLine } from './listing';

const ANY = '';
const SEGMENT_CHIPS = [
  { value: '', label: 'All', icon: LayoutGrid },
  { value: 'sale', label: 'Ready', icon: House },
  { value: 'rent', label: 'Rent', icon: KeyRound },
  { value: 'offplan', label: 'Off-plan', icon: Construction },
] as const;
const SORT_LABELS: Record<InventorySort, string> = {
  newest: 'Newest',
  price_asc: 'Price, low to high',
  price_desc: 'Price, high to low',
  area_desc: 'Largest first',
  annual_rent_asc: 'Rent, low to high',
  annual_rent_desc: 'Rent, high to low',
  handover_asc: 'Handover, soonest',
  handover_desc: 'Handover, latest',
  completion_desc: 'Most built',
};
const BEDS_LABELS: Record<Beds, string> = { '': 'Any', studio: 'Studio', '1': '1', '2': '2', '3': '3', '4': '4', '5+': '5+' };
const NO_OPTIONS: InventoryOptions = { communities: [], property_types: [], developers: [], furnishings: [] };
const RESTORE_MS = 5 * 60_000;

export { ListingDetailPage } from './ListingDetailPage';

// The list as it was when a listing was opened, so Back lands on the same card with "Show more" pages kept.
let lastList: { key: string; page: Page; scrollY: number; at: number } | null = null;

/** Keeps typing instant; the URL (and the request) follow after a pause. */
function useDraft(value: string, commit: (v: string) => void, ms = 400): [string, (v: string) => void] {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const t = setTimeout(() => commit(draft), ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);
  return [draft, setDraft];
}

function DraftField({ label, value, onCommit, numeric, placeholder }: {
  label: string;
  value: string;
  onCommit: (v: string) => void;
  numeric?: boolean;
  placeholder?: string;
}) {
  const [draft, setDraft] = useDraft(value, (v) => onCommit(v.trim()));
  return (
    <Field
      label={label}
      value={draft}
      onChange={(v) => setDraft(numeric ? v.replace(/[^\d.]/g, '') : v)}
      inputMode={numeric ? 'numeric' : 'text'}
      maxLength={numeric ? 12 : 100}
      placeholder={placeholder ?? 'Any'}
    />
  );
}

/** A pick list from the server's own values (with counts); typing when the server offers none. */
function PickOrType({ label, value, options, onChange }: { label: string; value: string; options: InventoryOption[]; onChange: (v: string) => void }) {
  if (options.length === 0) return <DraftField label={label} value={value} onCommit={onChange} />;
  const listed = options.some((o) => o.value === value);
  return (
    <Select
      label={label}
      value={value}
      onChange={onChange}
      options={[
        { value: ANY, label: 'Any' },
        ...(value && !listed ? [{ value, label: value }] : []),
        ...options.map((o) => ({ value: o.value, label: `${o.value} (${o.listings})` })),
      ]}
    />
  );
}

function ListingCard({ listing: l, onOpen }: { listing: InventoryListing; onOpen: () => void }) {
  const offplan = offplanLine(l);
  const place = placeLine(l);
  const spec = [l.property_type, specLine(l)].filter(Boolean).join(' · ');
  return (
    <Card className="listing-card">
      <div className="listing-card__top">
        <span className="listing-card__price">{priceLine(l)}</span>
        {l.segment && <Tag tone={SEGMENT_TONES[l.segment]}>{SEGMENT_LABELS[l.segment]}</Tag>}
      </div>
      {/* Its ::after covers the card, so a tap anywhere opens the listing; the portal link sits above it. */}
      <Link to={`/inventory/${l.id}`} className="listing-card__open" onClick={onOpen}>
        {l.title ? (
          <span className="listing-card__title" dir="auto">
            {l.title}
          </span>
        ) : (
          <span className="sr-only">Open listing</span>
        )}
      </Link>
      {spec && <div className="listing-card__line">{spec}</div>}
      {place && (
        <div className="listing-card__line listing-card__place">
          <MapPin size={14} aria-hidden />
          {place}
        </div>
      )}
      {offplan && <div className="listing-card__line">{offplan}</div>}
      <div className="listing-card__foot">
        <span className="listing-card__ref">{l.reference_number ? `Ref ${l.reference_number}` : ''}</span>
        {l.url && (
          <a href={l.url} target="_blank" rel="noopener noreferrer">
            View on {portalName(l.url)}
            <ExternalLink size={14} aria-hidden />
          </a>
        )}
      </div>
    </Card>
  );
}

interface Results {
  key: string;
  page: Page | null;
  error: string | null;
}

export function InventoryPage() {
  const search = useSearch();
  const q = queryFromSearch(search);
  const key = searchFromQuery(q);
  const segment = q.segment ?? '';
  const set = (next: InventoryQuery) => navigate(`/inventory${searchFromQuery(next)}`, { replace: true });
  const put = (patch: Partial<InventoryQuery>) => set({ ...q, ...patch });

  const [text, setText] = useDraft(q.text ?? '', (v) => put({ text: v.trim() || undefined }), 300);
  const [options, setOptions] = useState<InventoryOptions>(NO_OPTIONS);
  const [more, setMore] = useState(extraCount(q) > 0);
  const restored = useRef(lastList && lastList.key === key && Date.now() - lastList.at < RESTORE_MS ? lastList : null);
  const [results, setResults] = useState<Results>({ key, page: restored.current?.page ?? null, error: null });
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    // Pick lists are a nicety: without them the filters take typed values.
    api('GET /api/inventory/options').then(setOptions, () => {});
  }, []);

  useEffect(() => {
    const y = restored.current?.scrollY;
    if (y) requestAnimationFrame(() => window.scrollTo(0, y));
  }, []);

  useEffect(() => {
    if (restored.current?.key === key) return;
    restored.current = null;
    let live = true;
    setResults({ key, page: null, error: null });
    api('GET /api/inventory', { query: q }).then(
      (page) => live && setResults({ key, page, error: null }),
      (err: unknown) => live && setResults({ key, page: null, error: errorMessage(err) }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const page = results.key === key ? results.page : null;
  const showMore = async () => {
    if (!page) return;
    setLoadingMore(true);
    try {
      const next = await api('GET /api/inventory', { query: { ...q, offset: String(page.items.length) } });
      setResults((r) => (r.key === key && r.page ? { ...r, page: { ...next, items: [...r.page.items, ...next.items] } } : r));
    } catch (err) {
      setResults((r) => ({ ...r, error: errorMessage(err) }));
    } finally {
      setLoadingMore(false);
    }
  };

  const rent = segment === 'rent';
  const priceMinKey = rent ? 'annual_rent_min' : 'price_min';
  const priceMaxKey = rent ? 'annual_rent_max' : 'price_max';
  const year = new Date().getFullYear();
  const handoverYears = Array.from({ length: 8 }, (_, i) => String(year + i));
  const handover = q.handover_to?.endsWith('-12-31') ? q.handover_to.slice(0, 4) : (q.handover_to ?? '');
  const extras = extraCount(q);
  const anySet = key !== '' && key !== `?segment=${segment}`;

  return (
    <div className="stack">
      <TopbarExtra>
        <div className="topbar-search">
          <Search size={16} aria-hidden />
          <input type="search" placeholder="Search listings" aria-label="Search listings" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
      </TopbarExtra>

      <div className="chips-row" role="group" aria-label="Segment">
        {SEGMENT_CHIPS.map((c) => (
          <Chip key={c.value} icon={c.icon} selected={segment === c.value} onClick={() => set(withSegment(q, c.value as InventorySegment | ''))}>
            {c.label}
          </Chip>
        ))}
      </div>

      <div className="inventory-filters">
        <PickOrType label="Community" value={q.community ?? ''} options={options.communities} onChange={(v) => put({ community: v || undefined })} />
        <PickOrType label="Property type" value={q.property_type ?? ''} options={options.property_types} onChange={(v) => put({ property_type: v || undefined })} />
        <Select
          label="Beds"
          value={bedsOf(q)}
          onChange={(v) => set(withBeds(q, v))}
          options={BEDS.map((b) => ({ value: b, label: BEDS_LABELS[b] }))}
        />
        <Select
          label="Sort"
          value={q.sort ?? 'newest'}
          onChange={(v) => put({ sort: v === 'newest' ? undefined : v })}
          options={sortsFor(segment).map((s) => ({ value: s, label: SORT_LABELS[s] }))}
        />
        <DraftField label={rent ? 'Min rent / year (AED)' : 'Min price (AED)'} value={q[priceMinKey] ?? ''} numeric onCommit={(v) => put({ [priceMinKey]: v || undefined })} />
        <DraftField label={rent ? 'Max rent / year (AED)' : 'Max price (AED)'} value={q[priceMaxKey] ?? ''} numeric onCommit={(v) => put({ [priceMaxKey]: v || undefined })} />
      </div>

      <div className="inventory-actions">
        <Button variant="ghost" small aria-expanded={more} onClick={() => setMore(!more)}>
          <SlidersHorizontal size={16} aria-hidden />
          {more ? 'Fewer filters' : 'More filters'}
          {extras > 0 && ` (${extras})`}
        </Button>
        {anySet && (
          <Button variant="ghost" small onClick={() => set(segment ? { segment } : {})}>
            Clear filters
          </Button>
        )}
      </div>

      {more && (
        <div className="inventory-filters">
          <DraftField label="Min size (sqft)" value={q.area_min ?? ''} numeric onCommit={(v) => put({ area_min: v || undefined })} />
          <DraftField label="Max size (sqft)" value={q.area_max ?? ''} numeric onCommit={(v) => put({ area_max: v || undefined })} />
          <DraftField label="Building" value={q.building ?? ''} onCommit={(v) => put({ building: v || undefined })} />
          <PickOrType label="Furnishing" value={q.furnishing ?? ''} options={options.furnishings} onChange={(v) => put({ furnishing: v || undefined })} />
          {rent && (
            <Select
              label="Rent paid"
              value={q.rent_frequency ?? ANY}
              onChange={(v) => put({ rent_frequency: v || undefined })}
              options={[
                { value: ANY, label: 'Any' },
                { value: 'yearly', label: 'Yearly' },
                { value: 'monthly', label: 'Monthly' },
                { value: 'weekly', label: 'Weekly' },
                { value: 'daily', label: 'Daily' },
              ]}
            />
          )}
          {segment === 'offplan' && (
            <>
              <PickOrType label="Developer" value={q.developer ?? ''} options={options.developers} onChange={(v) => put({ developer: v || undefined })} />
              <DraftField label="Project" value={q.project ?? ''} onCommit={(v) => put({ project: v || undefined })} />
              <Select
                label="Handover by"
                value={handover}
                onChange={(v) => put({ handover_to: v ? `${v}-12-31` : undefined })}
                options={[
                  { value: ANY, label: 'Any time' },
                  ...(handover && !handoverYears.includes(handover) ? [{ value: handover, label: handover }] : []),
                  ...handoverYears.map((y) => ({ value: y, label: `End of ${y}` })),
                ]}
              />
              <Select
                label="Built at least"
                value={q.completion_min ?? ANY}
                onChange={(v) => put({ completion_min: v || undefined })}
                options={[{ value: ANY, label: 'Any' }, ...['25', '50', '75'].map((p) => ({ value: p, label: `${p}%` }))]}
              />
              <Select
                label="Down payment up to"
                value={q.down_payment_max ?? ANY}
                onChange={(v) => put({ down_payment_max: v || undefined })}
                options={[{ value: ANY, label: 'Any' }, ...['10', '20', '30', '50'].map((p) => ({ value: p, label: `${p}%` }))]}
              />
              <Select
                label="Pay after handover"
                value={q.post_handover ?? ANY}
                onChange={(v) => put({ post_handover: (v || undefined) as InventoryQuery['post_handover'] })}
                options={[
                  { value: ANY, label: 'Any' },
                  { value: 'true', label: 'Yes' },
                  { value: 'false', label: 'No, paid by handover' },
                ]}
              />
              <Select
                label="Sold by"
                value={q.sale_type ?? ANY}
                onChange={(v) => put({ sale_type: (v || undefined) as InventoryQuery['sale_type'] })}
                options={[
                  { value: ANY, label: 'Any' },
                  { value: 'new', label: 'The developer' },
                  { value: 'resale', label: 'An owner (resale)' },
                ]}
              />
            </>
          )}
        </div>
      )}

      {results.error && <Notice tone="error">{results.error}</Notice>}
      {!page && !results.error && <Spinner />}
      {page && (
        <p className="inventory-count" aria-live="polite">
          {page.total === 1 ? '1 listing' : `${page.total.toLocaleString('en-US')} listings`}
        </p>
      )}
      {page && page.total === 0 && <Empty>No listings match.</Empty>}
      {page?.items.map((l) => (
        <ListingCard key={l.id} listing={l} onOpen={() => (lastList = { key, page, scrollY: window.scrollY, at: Date.now() })} />
      ))}
      {page && page.items.length < page.total && (
        <Button variant="secondary" block busy={loadingMore} onClick={() => void showMore()}>
          Show more ({page.total - page.items.length} left)
        </Button>
      )}
    </div>
  );
}
