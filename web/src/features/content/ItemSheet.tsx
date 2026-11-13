import { CONTENT_TYPES, SEO_TAGS, type ContentHitView, type ContentInput, type ContentItem, type ContentType, type PatientListItem } from '@contracts';
import { Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { practiceToday, fullTime } from '../../lib/format';
import { Button, Chip, Field, Notice, Select, Sheet, Spinner, Tag } from '../../ui';
import { snoozeFromPicker } from '../inbox/actions-model';
import { createRefKeeper, sendOnce } from '../inbox/model';
import { createLatest } from '../reputation/model';
import { failureCode, type ContentClient } from './api';
import { PostResults, PUBLISH_MOVED, publishedText, StatusPill, TypeLine } from './ItemCard';
import {
  blankInput,
  channelOptions,
  channelsFor,
  CHECK_DEBOUNCE_MS,
  checkText,
  consentLine,
  consentOutcomeText,
  contentErrorText,
  hitLabels,
  inputChanged,
  inputOf,
  inputReady,
  LIMITS,
  maxBody,
  sheetActions,
  TAG_LABELS,
  toggleChannel,
  toggleTag,
  TYPE_LABELS,
  unsafeHits,
  type SheetAction,
} from './model';

const SEARCH_PAUSE_MS = 300;
const SEARCH_MIN = 2;

type Busy = SheetAction | null;
type Note = { tone: 'ok' | 'warn' | 'error'; text: string } | null;

/** The check's answer for one text: the hits it found in exactly those words. */
interface Checked {
  text: string;
  hits: ContentHitView[];
}

/** The featured-patient picker: FD-19's search, one pick, or no one. The name shows here and nowhere in a log. */
function PatientPicker({ client, name, disabled, onPick }: { client: ContentClient; name: string | null; disabled: boolean; onPick: (p: { id: string; name: string } | null) => void }) {
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<PatientListItem[] | null>(null);
  const q = term.trim();

  useEffect(() => {
    if (q.length < SEARCH_MIN) {
      setResults(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      client.searchPatients(q).then(
        (rows) => alive && setResults(rows),
        (err: unknown) => {
          console.warn('content patient search failed', failureCode(err));
          if (alive) setResults([]);
        },
      );
    }, SEARCH_PAUSE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, client]);

  if (name !== null) {
    return (
      <div className="ct-patient">
        <strong dir="auto">{name || 'A patient no longer in the record'}</strong>
        {!disabled && (
          <button type="button" className="icon-btn" aria-label="Feature no one" onClick={() => onPick(null)}>
            <X size={16} aria-hidden />
          </button>
        )}
      </div>
    );
  }
  if (disabled) return <p className="small muted">No one featured.</p>;
  return (
    <div className="ct-patient-search">
      <div className="ib-search">
        <Search size={16} aria-hidden />
        <input type="search" aria-label="Search patients by name or phone" placeholder="Search name or phone" value={term} onChange={(e) => setTerm(e.target.value)} />
      </div>
      {results === null ? (
        q.length >= SEARCH_MIN && <Spinner />
      ) : results.length === 0 ? (
        <p className="small muted">No patients match.</p>
      ) : (
        <ul className="ct-patient-results">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="ct-patient-result"
                onClick={() => {
                  setTerm('');
                  onPick({ id: p.id, name: `${p.first_name} ${p.last_name}` });
                }}
              >
                <span dir="auto">
                  {p.first_name} {p.last_name}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The editor (plan FD-75 "ItemSheet"): title, body, the picture's words, channels and tags, with the content check run
 * on the words 400 ms after the last keystroke (and nowhere else until a save); the featured patient with the consent
 * state; and the actions the status allows. `item` null is New item.
 */
function ItemBody({ item: initial, client, canAct, onChange, onCreated, onDeleted }: {
  item: ContentItem | null;
  client: ContentClient;
  canAct: boolean;
  onChange: (i: ContentItem) => void;
  onCreated: (i: ContentItem) => void;
  onDeleted: (id: number) => void;
}) {
  const [item, setItem] = useState<ContentItem | null>(initial);
  const [input, setInput] = useState<ContentInput>(initial ? inputOf(initial) : blankInput());
  const [patientName, setPatientName] = useState<string | null>(initial?.featured?.name ?? null);
  const [checked, setChecked] = useState<Checked | null>(initial ? { text: checkText(inputOf(initial)), hits: initial.hits } : null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState<Busy>(null);
  const [note, setNote] = useState<Note>(null);
  const [declining, setDeclining] = useState(false);
  const [declineNote, setDeclineNote] = useState('');
  const [scheduling, setScheduling] = useState(false);
  const [date, setDate] = useState(practiceToday());
  const [time, setTime] = useState('09:00');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const latest = useRef(createLatest());
  const refs = useRef(createRefKeeper());
  const ids = { decline: useId(), date: useId(), time: useId() };

  const readOnly = item?.status === 'published';
  const text = checkText(input);
  const patientId = input.featured_patient_id;

  useEffect(() => {
    setCheckFailed(false);
    if (input.title.trim() === '' && input.body.trim() === '' && (input.visual ?? '').trim() === '') {
      latest.current.accept(latest.current.issue());
      setChecked({ text, hits: [] });
      return;
    }
    const seq = latest.current.issue();
    const timer = setTimeout(() => {
      client.check(text, patientId).then(
        (hits) => {
          if (latest.current.accept(seq)) setChecked({ text, hits });
        },
        (err: unknown) => {
          console.warn('content check failed', failureCode(err));
          if (latest.current.accept(seq)) setCheckFailed(true);
        },
      );
    }, CHECK_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // The check runs on the words and the featured patient; `round` is Check again after a failed check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, patientId, round, client]);

  const pending = checked === null || checked.text !== text;
  const hits = checked?.hits ?? [];
  const labels = hitLabels(hits);
  const dirty = item === null || inputChanged(input, item);
  const ready = inputReady(input);
  const actions = item === null ? (['save'] as SheetAction[]) : sheetActions(item, canAct);

  const set = (patch: Partial<ContentInput>): void => setInput((i) => ({ ...i, ...patch }));
  const setType = (type: ContentType): void => setInput((i) => ({ ...i, type, channels: channelsFor(type, i.channels) }));
  const took = (next: ContentItem): void => {
    setItem(next);
    setInput(inputOf(next));
    setPatientName(next.featured?.name ?? null);
    onChange(next);
  };

  /** Runs one action; a refusal shows its fixed sentence, a content_unsafe its hits in place. */
  const run = async (what: SheetAction, fn: () => Promise<void>): Promise<void> => {
    setBusy(what);
    setNote(null);
    try {
      await fn();
    } catch (err) {
      console.warn('content action failed', what, failureCode(err));
      const refused = unsafeHits(err);
      if (refused !== null) {
        latest.current.accept(latest.current.issue());
        setChecked({ text, hits: refused });
      }
      setNote({ tone: 'error', text: contentErrorText(err) });
    } finally {
      setBusy(null);
    }
  };

  /**
   * Saves the editor's words when they changed; answers the item as the server now has it. A new item is handed to
   * `onCreated` by the caller once its last call has answered, since that swaps this sheet for the item's own.
   */
  const saved = async (): Promise<ContentItem> => {
    if (item === null) return client.create(input);
    if (!dirty) return item;
    const next = await client.update(item.id, input);
    took(next);
    return next;
  };

  const save = () =>
    run('save', async () => {
      const cur = await saved();
      if (item === null) onCreated(cur);
      else setNote({ tone: 'ok', text: 'Saved.' });
    });
  const submit = () =>
    run('submit', async () => {
      const cur = await saved();
      let next: ContentItem;
      try {
        next = await client.submit(cur.id);
      } catch (err) {
        if (item === null) onCreated(cur);
        throw err;
      }
      if (item === null) return onCreated(next);
      took(next);
      setNote(next.status === 'needs_consent' ? { tone: 'warn', text: 'Waiting for the patient’s signed photo consent before review.' } : { tone: 'ok', text: 'Sent for approval.' });
    });
  const approve = (cur: ContentItem) => run('approve', async () => took(await client.approve(cur.id, cur.version)));
  const decline = (cur: ContentItem) =>
    run('decline', async () => {
      took(await client.decline(cur.id, declineNote.trim() === '' ? null : declineNote.trim()));
      setDeclining(false);
      setDeclineNote('');
    });
  const schedule = (cur: ContentItem) =>
    run('schedule', async () => {
      const at = snoozeFromPicker(date, time);
      if (at === null) {
        setNote({ tone: 'error', text: 'Pick a time in the future.' });
        return;
      }
      took(await client.schedule(cur.id, at));
      setScheduling(false);
    });
  const unschedule = (cur: ContentItem) => run('unschedule', async () => took(await client.schedule(cur.id, null)));
  const markPublished = (cur: ContentItem) => run('mark_published', async () => took(await client.published(cur.id)));
  const publishNow = (cur: ContentItem) =>
    run('publish_now', async () => {
      let next: ContentItem;
      try {
        next = await client.publishNow(cur.id);
      } catch (err) {
        // A refusal at publish time moved the item (to needs consent, or back to drafting with a note): show it there.
        if (PUBLISH_MOVED.includes(failureCode(err))) await client.get(cur.id).then(took, (e: unknown) => console.warn('content item failed to load', failureCode(e)));
        throw err;
      }
      took(next);
      setNote(publishedText(next));
    });
  const requestConsent = (cur: ContentItem) =>
    run('request_consent', async () => {
      const res = await sendOnce(refs.current, { body: `consent:${cur.id}`, subject: null }, (ref) => client.requestConsent(cur.id, ref));
      took(res.item);
      setNote({ tone: res.outcome === 'sent' ? 'ok' : 'warn', text: consentOutcomeText(res.outcome, res.reason) });
    });
  const checkAgain = (cur: ContentItem) =>
    run('check_again', async () => {
      const next = await client.consentCheck(cur.id);
      took(next);
      setNote(next.status === 'in_review' ? { tone: 'ok', text: 'Consent found. Sent for approval.' } : { tone: 'warn', text: 'No signed photo consent yet.' });
    });
  const remove = (cur: ContentItem) =>
    run('delete', async () => {
      await client.remove(cur.id);
      onDeleted(cur.id);
    });

  const off = busy !== null;
  const submitOff = off || !ready || pending || hits.length > 0;
  const statusLine = item === null ? null : item.status === 'scheduled' && item.scheduled_for ? `Scheduled for ${fullTime(item.scheduled_for)}` : item.status === 'published' && item.published_at ? `Published ${fullTime(item.published_at)}` : null;

  return (
    <div className="ct-sheet">
      {item !== null && (
        <div className="ct-sheet__status">
          <TypeLine item={item} />
          <StatusPill status={item.status} />
          <span className="small muted">{item.source_label}</span>
        </div>
      )}
      {statusLine && <p className="small">{statusLine}</p>}
      {item !== null && <PostResults item={item} />}
      {item?.review_note && (
        <Notice tone="warn">
          <strong>Sent back: </strong>
          <span dir="auto">{item.review_note}</span>
        </Notice>
      )}

      <Select label="Type" value={input.type} disabled={readOnly} onChange={setType} options={CONTENT_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] }))} />
      <Field label="Title" value={input.title} maxLength={LIMITS.title} disabled={readOnly} dir="auto" onChange={(v) => set({ title: v })} />
      <Field
        label="Text"
        multiline
        rows={input.type === 'blog_article' ? 14 : 7}
        value={input.body}
        maxLength={maxBody(input.type)}
        disabled={readOnly}
        dir="auto"
        hint={`${input.body.length} / ${maxBody(input.type)}`}
        onChange={(v) => set({ body: v })}
      />
      <Field
        label="Picture, in words"
        multiline
        rows={2}
        value={input.visual ?? ''}
        maxLength={LIMITS.visual}
        disabled={readOnly}
        dir="auto"
        hint="Describe the picture. No photo is uploaded or stored here."
        onChange={(v) => set({ visual: v === '' ? null : v })}
      />

      <div className="ct-check" aria-live="polite">
        {labels.length > 0 ? (
          <span className="tags">
            {labels.map((l) => (
              <Tag key={l} tone="red">
                {l}
              </Tag>
            ))}
          </span>
        ) : checkFailed ? (
          <span className="small ct-check__fail">
            The check could not run.{' '}
            <button type="button" className="ct-link" onClick={() => setRound((n) => n + 1)}>
              Check again
            </button>
          </span>
        ) : pending ? (
          <span className="small muted">Checking…</span>
        ) : (
          <span className="small ct-check__ok">Passes the content rules</span>
        )}
      </div>

      <fieldset className="ct-fieldset" disabled={readOnly}>
        <legend className="field__label">Channels</legend>
        <div className="ct-chips">
          {channelOptions(input.type).map((o) => (
            <Chip key={o.value} selected={input.channels.includes(o.value)} onClick={() => set({ channels: toggleChannel(input.channels, o.value) })}>
              {o.label}
            </Chip>
          ))}
        </div>
      </fieldset>
      <fieldset className="ct-fieldset" disabled={readOnly}>
        <legend className="field__label">Search tags</legend>
        <div className="ct-chips">
          {SEO_TAGS.map((t) => (
            <Chip key={t} selected={input.tags.includes(t)} onClick={() => set({ tags: toggleTag(input.tags, t) })}>
              {TAG_LABELS[t]}
            </Chip>
          ))}
        </div>
      </fieldset>

      <section className="ct-fieldset" aria-label="Featured patient">
        <span className="field__label">Featured patient</span>
        <PatientPicker
          client={client}
          name={patientId === null ? null : patientName}
          disabled={readOnly}
          onPick={(p) => {
            set({ featured_patient_id: p?.id ?? null });
            setPatientName(p?.name ?? null);
          }}
        />
        {item?.featured && item.featured.patient_id === patientId ? (
          <p className={`ct-consent ct-consent--${item.featured.consent}`}>{consentLine(item.featured)}</p>
        ) : patientId !== null ? (
          <p className="ct-consent ct-consent--needed">Photo consent is checked when you send it for approval.</p>
        ) : (
          <p className="small muted">A post may show a patient's smile only with their signed photo consent on file, and never their name.</p>
        )}
      </section>

      {note && <Notice tone={note.tone}>{note.text}</Notice>}

      {declining && item !== null && (
        <div className="ct-inline">
          <label className="field__label" htmlFor={ids.decline}>
            What should change? (optional)
          </label>
          <textarea id={ids.decline} className="textarea" rows={3} maxLength={LIMITS.note} value={declineNote} onChange={(e) => setDeclineNote(e.target.value)} />
          <div className="ct-actions">
            <Button variant="secondary" small disabled={off} onClick={() => setDeclining(false)}>
              Cancel
            </Button>
            <Button small busy={busy === 'decline'} disabled={off} onClick={() => void decline(item)}>
              Send back
            </Button>
          </div>
        </div>
      )}
      {scheduling && item !== null && (
        <div className="ct-inline ct-schedule">
          <div className="field">
            <label className="field__label" htmlFor={ids.date}>
              Date (practice time)
            </label>
            <input id={ids.date} className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="field">
            <label className="field__label" htmlFor={ids.time}>
              Time
            </label>
            <input id={ids.time} className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
          <div className="ct-actions">
            <Button variant="secondary" small disabled={off} onClick={() => setScheduling(false)}>
              Cancel
            </Button>
            <Button small busy={busy === 'schedule'} disabled={off} onClick={() => void schedule(item)}>
              Schedule
            </Button>
          </div>
        </div>
      )}

      {actions.length > 0 && (
        <div className="ct-actions ct-actions--sheet">
          {actions.includes('save') && (
            <Button variant="secondary" disabled={off || !ready || !dirty} busy={busy === 'save'} onClick={() => void save()}>
              {item !== null && dirty && ['in_review', 'approved', 'scheduled'].includes(item.status) ? 'Save and send back to drafting' : 'Save'}
            </Button>
          )}
          {item === null && (
            <Button disabled={submitOff} busy={busy === 'submit'} onClick={() => void submit()}>
              Send for approval
            </Button>
          )}
          {item !== null && actions.includes('submit') && (
            <Button disabled={submitOff} busy={busy === 'submit'} onClick={() => void submit()}>
              Send for approval
            </Button>
          )}
          {item !== null && actions.includes('approve') && (
            <Button disabled={off || dirty || pending || hits.length > 0} busy={busy === 'approve'} onClick={() => void approve(item)}>
              Approve
            </Button>
          )}
          {item !== null && actions.includes('decline') && !declining && (
            <Button variant="secondary" disabled={off || dirty} onClick={() => setDeclining(true)}>
              Decline
            </Button>
          )}
          {item !== null && actions.includes('request_consent') && (
            <Button variant="secondary" disabled={off || dirty} busy={busy === 'request_consent'} onClick={() => void requestConsent(item)}>
              Request consent
            </Button>
          )}
          {item !== null && actions.includes('check_again') && (
            <Button variant="secondary" disabled={off || dirty} busy={busy === 'check_again'} onClick={() => void checkAgain(item)}>
              Check again
            </Button>
          )}
          {item !== null && actions.includes('schedule') && !scheduling && (
            <Button disabled={off || dirty} onClick={() => setScheduling(true)}>
              Schedule
            </Button>
          )}
          {item !== null && actions.includes('unschedule') && (
            <Button variant="secondary" disabled={off || dirty} busy={busy === 'unschedule'} onClick={() => void unschedule(item)}>
              Unschedule
            </Button>
          )}
          {item !== null && actions.includes('publish_now') && (
            <Button disabled={off || dirty} busy={busy === 'publish_now'} onClick={() => void publishNow(item)}>
              Publish now
            </Button>
          )}
          {item !== null && actions.includes('mark_published') && (
            <Button variant="secondary" disabled={off || dirty} busy={busy === 'mark_published'} onClick={() => void markPublished(item)}>
              Mark published
            </Button>
          )}
          {item !== null && actions.includes('delete') &&
            (confirmDelete ? (
              <Button variant="danger" busy={busy === 'delete'} disabled={off} onClick={() => void remove(item)}>
                Delete for good
              </Button>
            ) : (
              <Button variant="ghost" disabled={off} onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            ))}
        </div>
      )}
      {item !== null && !canAct && ['in_review', 'approved', 'scheduled'].includes(item.status) && (
        <p className="small muted">Only a named staff member can approve, schedule or publish content.</p>
      )}
      {item !== null && dirty && !readOnly && ['in_review', 'approved', 'scheduled', 'needs_consent'].includes(item.status) && (
        <p className="small muted">Save your edits first.</p>
      )}
    </div>
  );
}

/**
 * An item's sheet: `id` loads it fresh (so `?item=<id>` opens any item, on the page or not); `id` "new" is New item.
 * Closing drops the editor's state.
 */
export function ItemSheet({ id, client, canAct, onClose, onChange, onCreated, onDeleted }: {
  id: number | 'new' | null;
  client: ContentClient;
  canAct: boolean;
  onClose: () => void;
  onChange: (i: ContentItem) => void;
  onCreated: (i: ContentItem) => void;
  onDeleted: (id: number) => void;
}) {
  const [loaded, setLoaded] = useState<{ id: number; item: ContentItem } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (typeof id !== 'number') return;
    let alive = true;
    setFailed(null);
    client.get(id).then(
      (item) => alive && setLoaded({ id, item }),
      (err: unknown) => {
        console.warn('content item failed to load', failureCode(err));
        if (alive) setFailed(contentErrorText(err));
      },
    );
    return () => {
      alive = false;
    };
  }, [id, client]);

  const current = typeof id === 'number' && loaded?.id === id ? loaded.item : null;
  // The sheet's title follows the item as the server last answered it.
  const changed = (item: ContentItem): void => {
    setLoaded({ id: item.id, item });
    onChange(item);
  };
  return (
    <Sheet open={id !== null} title={id === 'new' ? 'New item' : (current?.title ?? 'Content')} onClose={onClose}>
      {id === 'new' ? (
        <ItemBody item={null} client={client} canAct={canAct} onChange={onChange} onCreated={onCreated} onDeleted={onDeleted} />
      ) : current !== null ? (
        <ItemBody key={current.id} item={current} client={client} canAct={canAct} onChange={changed} onCreated={onCreated} onDeleted={onDeleted} />
      ) : failed ? (
        <Notice tone="error">{failed}</Notice>
      ) : (
        <Spinner />
      )}
    </Sheet>
  );
}
