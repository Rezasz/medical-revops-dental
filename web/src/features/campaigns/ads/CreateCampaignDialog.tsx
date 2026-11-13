import type { AdPlatform, AdType } from '@contracts';
import { useEffect, useState } from 'react';
import { Button, Field, Notice, Select, Sheet } from '../../../ui';
import type { AdsStore } from './api';
import { AD_PLATFORM_LABELS, AD_PLATFORM_ORDER, AD_TYPE_LABELS, AD_TYPES_BY_PLATFORM, adsErrorText, adsFailureCode, afterEdit, createBody, landingOptions, type CreateErrors, type CreateForm } from './ads';

const START: CreateForm = { platform: 'google', type: 'search', name: '', budget: '', landing_path: '' };

/**
 * Create campaign (admins): the platform and type, a name, a daily budget and a landing page from the website's
 * published pages. The server builds the final URL with our own campaign code; nothing about a patient goes with it.
 */
export function CreateCampaignDialog({ open, onClose, store }: { open: boolean; onClose: () => void; store: AdsStore }) {
  const [form, setForm] = useState<CreateForm>(START);
  const [errors, setErrors] = useState<CreateErrors>({});
  const [pages, setPages] = useState<{ value: string; label: string }[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setForm(START);
    setErrors({});
    setNote(null);
    setPages(null);
    store.client.pages().then(
      (list) => {
        if (!live) return;
        const options = landingOptions(list);
        setPages(options);
        setForm((f) => ({ ...f, landing_path: options[0]?.value ?? '' }));
      },
      (err: unknown) => {
        console.warn('site pages load failed', adsFailureCode(err));
        if (live) setPages([]);
      },
    );
    return () => {
      live = false;
    };
  }, [open, store]);

  const set = (patch: Partial<CreateForm>): void => {
    setForm((f) => ({ ...f, ...patch }));
    setErrors((e) => afterEdit(e, patch));
  };

  const submit = async (): Promise<void> => {
    const checked = createBody(form);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setErrors({});
    setNote(null);
    setBusy(true);
    try {
      await store.client.create(checked.body);
      await store.reload();
      onClose();
    } catch (err) {
      console.warn('ads create failed', adsFailureCode(err));
      setNote(adsErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} title="Create campaign" onClose={onClose}>
      <form
        className="ads-create"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Select<AdPlatform>
          label="Platform"
          value={form.platform}
          onChange={(platform) => set({ platform, type: AD_TYPES_BY_PLATFORM[platform][0] as AdType })}
          options={AD_PLATFORM_ORDER.map((p) => ({ value: p, label: AD_PLATFORM_LABELS[p] }))}
        />
        <Select<AdType> label="Type" value={form.type} onChange={(type) => set({ type })} options={AD_TYPES_BY_PLATFORM[form.platform].map((t) => ({ value: t, label: AD_TYPE_LABELS[t] }))} />
        <Field label="Campaign name" value={form.name} onChange={(name) => set({ name })} maxLength={80} error={errors.name ?? null} required />
        <Field label="Daily budget ($)" value={form.budget} onChange={(budget) => set({ budget })} placeholder="25" hint="$5 to $500 a day." error={errors.budget ?? null} required />
        {pages === null ? (
          <p className="muted small">Loading your website's pages…</p>
        ) : pages.length === 0 ? (
          <Notice tone="warn">No published page to land on. Publish a page in Website first.</Notice>
        ) : (
          <Select<string> label="Landing page" value={form.landing_path} onChange={(landing_path) => set({ landing_path })} options={pages} />
        )}
        {errors.landing_path && <p className="field__error">{errors.landing_path}</p>}
        <p className="small muted">The ad links to the page with our own campaign code, so booked patients are matched here. No patient list goes to the platform.</p>
        {note && <Notice tone="error">{note}</Notice>}
        <div className="ads-create__actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={pages === null || pages.length === 0}>
            Create campaign
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
