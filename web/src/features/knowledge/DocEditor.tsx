import { KNOWLEDGE_BODY_MAX, KNOWLEDGE_SOURCE_NAME_MAX, KNOWLEDGE_TITLE_MAX, type KnowledgeDoc, type KnowledgeInput, type ReviewEveryDays } from '@contracts';
import { useEffect, useState, type ChangeEvent } from 'react';
import { navigate } from '../../app/router';
import { serverNow } from '../../lib/clock';
import { ApiError, errorMessage } from '../../lib/api';
import { Button, Field, Notice, Segmented, Spinner, Toggle } from '../../ui';
import { createDoc, deleteDoc, fetchDoc, markReviewed, updateDoc } from './api';
import { checkFile, lastReadLabel, REVIEW_CHOICES, SOURCE_LABELS, statusOf } from './model';

type EditSource = KnowledgeInput['source'];
type Chunk = { seq: number; heading: string | null; chars: number };

const SOURCES: { value: EditSource; label: string }[] = [
  { value: 'text', label: 'Paste text' },
  { value: 'file', label: 'Upload a file' },
  { value: 'pdf', label: 'PDF text' },
];

const EMPTY: KnowledgeInput = { title: '', source: 'text', source_name: null, body: '', enabled: true, review_every_days: 180 };

const inputOf = (doc: KnowledgeDoc, body: string): KnowledgeInput => ({
  title: doc.title,
  // A web page (FD-67) is edited as pasted text: the editor only writes the admin's sources.
  source: doc.source === 'website' ? 'text' : doc.source,
  source_name: doc.source_name,
  body,
  enabled: doc.enabled,
  review_every_days: doc.review_every_days,
});

/**
 * One document: its fields, the passages it was split into, and for admins Save, Mark reviewed and Delete. `id` is a
 * document id, or "new" for an admin's empty editor. Staff see it read-only.
 */
/** FD-171: the past chats' document is written from its answers, so a change or a delete is refused with where to go. */
const docProblem = (err: unknown): string =>
  err instanceof ApiError && err.code === 'past_chats_document'
    ? 'This document is written from the answers under From past chats, on the Knowledge page. Edit or remove them there.'
    : errorMessage(err);

export function DocEditor({ id, admin }: { id: string; admin: boolean }) {
  const isNew = id === 'new';
  const docId = isNew ? null : Number(id);
  const [form, setForm] = useState<KnowledgeInput>(EMPTY);
  const [doc, setDoc] = useState<KnowledgeDoc | null>(null);
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = serverNow();

  const load = async (n: number) => {
    const res = await fetchDoc(n);
    setDoc(res.doc);
    setChunks(res.chunks);
    setForm(inputOf(res.doc, res.body));
  };

  useEffect(() => {
    if (docId === null) {
      setForm(EMPTY);
      setDoc(null);
      setChunks([]);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    fetchDoc(docId)
      .then((res) => {
        if (!alive) return;
        setDoc(res.doc);
        setChunks(res.chunks);
        setForm(inputOf(res.doc, res.body));
        setError(null);
      })
      .catch((err: unknown) => alive && setError(errorMessage(err)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [docId]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(docProblem(err));
    } finally {
      setBusy(false);
    }
  };

  const set = <K extends keyof KnowledgeInput>(key: K, value: KnowledgeInput[K]) => setForm((f) => ({ ...f, [key]: value }));

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const refused = checkFile(file);
    setFileError(refused);
    if (refused) return;
    const text = await file.text();
    setForm((f) => ({ ...f, body: text, source_name: file.name, title: f.title.trim() === '' ? file.name.replace(/\.(txt|md)$/i, '') : f.title }));
  };

  const save = () =>
    act(async () => {
      const body: KnowledgeInput = { ...form, title: form.title.trim(), source_name: form.source_name?.trim() || null };
      if (docId === null) {
        const { doc: made } = await createDoc(body);
        navigate(`/assistant/knowledge/${made.id}`, { replace: true });
        return;
      }
      await updateDoc(docId, body);
      await load(docId);
    });

  const review = () =>
    act(async () => {
      if (docId === null) return;
      setDoc((await markReviewed(docId)).doc);
    });

  const remove = () => {
    if (docId === null || !window.confirm(`Delete "${doc?.title ?? 'this document'}"? The assistant stops using it at once.`)) return;
    void act(async () => {
      await deleteDoc(docId);
      navigate('/assistant/knowledge');
    });
  };

  if (loading) return <Spinner />;
  if (isNew && !admin) return <Notice>Only admins add documents.</Notice>;
  if (!isNew && !doc) return <Notice tone="error">{error ?? 'Document not found.'}</Notice>;

  const status = doc ? statusOf(doc) : null;
  const ro = !admin;
  const canSave = form.title.trim() !== '' && form.body.trim() !== '' && form.body.length <= KNOWLEDGE_BODY_MAX;

  return (
    <div className="kn-editor">
      <div className="kn-editor__main card">
        {doc && status && (
          <p className="kn-editor__status small">
            <span className={`kn-dot kn-dot--${status.tone}`}>{status.label}</span>
            <span className="muted">Last read {lastReadLabel(doc.read_at, now, doc.status)}</span>
            <span className="muted">Reviewed {lastReadLabel(doc.reviewed_at, now)}</span>
          </p>
        )}
        <Field label="Title" value={form.title} maxLength={KNOWLEDGE_TITLE_MAX} dir="auto" disabled={ro} onChange={(v) => set('title', v)} />

        <div className="field">
          <span className="field__label">Source</span>
          {ro ? (
            <span>{SOURCE_LABELS[form.source]}</span>
          ) : (
            <Segmented label="Source" value={form.source} options={SOURCES} onChange={(v) => set('source', v)} />
          )}
        </div>
        {form.source === 'file' && !ro && (
          <div className="field">
            <label className="field__label" htmlFor="kn-file">
              Text or Markdown file
            </label>
            <input id="kn-file" className="kn-file" type="file" accept=".txt,.md,text/plain,text/markdown" onChange={(e) => void onFile(e)} />
            {fileError ? <span className="field__error">{fileError}</span> : <span className="field__hint">Up to 200 KB. A .txt or .md file, read as text.</span>}
          </div>
        )}
        <Field
          label="File name"
          hint={form.source === 'pdf' ? 'The PDF this text was copied from.' : 'Optional: where this text came from.'}
          value={form.source_name ?? ''}
          maxLength={KNOWLEDGE_SOURCE_NAME_MAX}
          disabled={ro}
          onChange={(v) => set('source_name', v)}
        />
        <div className="field">
          <label className="field__label" htmlFor="kn-body">
            Text
          </label>
          <textarea
            id="kn-body"
            className="textarea kn-body"
            rows={16}
            dir="auto"
            value={form.body}
            disabled={ro}
            onChange={(e) => set('body', e.target.value)}
            placeholder={'# Parking\n\nVisitor parking is behind the building.'}
          />
          <span className={form.body.length > KNOWLEDGE_BODY_MAX ? 'field__error' : 'field__hint'}>
            {form.body.length.toLocaleString('en-US')} / {KNOWLEDGE_BODY_MAX.toLocaleString('en-US')} characters. A line starting with # starts a new passage.
          </span>
        </div>
        <div className="kn-editor__row">
          <div className="field">
            <label className="field__label" htmlFor="kn-review">
              Review every
            </label>
            <select
              id="kn-review"
              className="select"
              value={String(form.review_every_days)}
              disabled={ro}
              onChange={(e) => set('review_every_days', Number(e.target.value) as ReviewEveryDays)}
            >
              {REVIEW_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <Toggle checked={form.enabled} disabled={ro} label="The assistant may use this" onChange={(v) => set('enabled', v)} />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        {admin && (
          <div className="kn-editor__actions">
            <Button onClick={() => void save()} busy={busy} disabled={!canSave}>
              Save
            </Button>
            {doc && (
              <Button variant="secondary" onClick={() => void review()} disabled={busy}>
                Mark reviewed
              </Button>
            )}
            {doc && (
              <Button variant="danger" onClick={remove} disabled={busy}>
                Delete
              </Button>
            )}
          </div>
        )}
      </div>

      {doc && (
        <aside className="kn-editor__side card" aria-labelledby="kn-chunks-title">
          <h2 id="kn-chunks-title" className="section-label">
            Split into {chunks.length} {chunks.length === 1 ? 'passage' : 'passages'}
          </h2>
          <ol className="kn-chunks">
            {chunks.map((c) => (
              <li key={c.seq}>
                <span dir="auto">{c.heading ?? 'No heading'}</span>
                <span className="muted small">{c.chars.toLocaleString('en-US')} characters</span>
              </li>
            ))}
          </ol>
        </aside>
      )}
    </div>
  );
}
