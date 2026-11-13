import type { ChatTrigger, ChatTriggerInput, SitePageSummary } from '@contracts';
import { useId, useState } from 'react';
import { ApiError } from '../../../lib/api';
import { Button, Field, Notice, Segmented, Select, Sheet, Toggle } from '../../../ui';
import type { ChatStore } from '../api-m5a';
import { DELAY_CHOICES, delayWords, hoursWords, MESSAGE_MAX, NAME_MAX, pageOptions, saveError, triggerIssues } from '../m5a';

const BLANK: ChatTriggerInput = { name: '', page_id: null, message: '', delay_seconds: 5, hours: 'any', enabled: true };

const fromTrigger = (t: ChatTrigger): ChatTriggerInput => ({ name: t.name, page_id: t.page?.id ?? null, message: t.message, delay_seconds: t.delay_seconds, hours: t.hours, enabled: t.enabled });

/** The delay's choices; a trigger saved with another whole number of seconds keeps its own as the first. */
const delayChoices = (current: number): number[] => (DELAY_CHOICES.includes(current) ? [...DELAY_CHOICES] : [current, ...DELAY_CHOICES]);

/**
 * New chat trigger, or a trigger's edit (admins): the name; Every page or one published page; the message with its counter;
 * the delay; when it shows; on or off. The browser checks what the server would refuse. A 422 `guardrail` lists its hits
 * under the message, in FD-69's words, as the lead-form dialog does.
 */
export function TriggerDialog({ trigger, pages, store, onClose }: { trigger: ChatTrigger | null; pages: SitePageSummary[]; store: ChatStore; onClose: () => void }) {
  const creating = trigger === null;
  const id = useId();
  const [draft, setDraft] = useState<ChatTriggerInput>(trigger === null ? BLANK : fromTrigger(trigger));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<ReturnType<typeof saveError> | null>(null);

  const edit = (patch: Partial<ChatTriggerInput>): void => {
    setDraft((d) => ({ ...d, ...patch }));
    setTouched(true);
    if (patch.message !== undefined) setRefused((r) => (r === null ? r : { ...r, hits: [] }));
  };
  const issues = triggerIssues(draft);
  const marked = (field: string): boolean => refused?.fields.includes(field) === true;

  const save = async (): Promise<void> => {
    setBusy(true);
    setRefused(null);
    try {
      if (creating) await store.create(draft);
      else await store.update(trigger.id, draft);
      onClose();
    } catch (err) {
      setRefused(err instanceof ApiError ? saveError(err.code, err.message) : saveError('network', ''));
      setBusy(false);
    }
  };

  return (
    <Sheet open title={creating ? 'New chat trigger' : `Edit ${trigger.name}`} onClose={onClose}>
      <form
        className="chat-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (issues.length === 0 && !busy) void save();
        }}
      >
        <Field label="Name" value={draft.name} maxLength={NAME_MAX} error={marked('name') ? 'Check the name.' : null} onChange={(name) => edit({ name })} />
        <Select<string>
          label="Page"
          value={draft.page_id === null ? '' : String(draft.page_id)}
          options={pageOptions(pages, trigger?.page ?? null)}
          onChange={(v) => edit({ page_id: v === '' ? null : Number(v) })}
        />

        <div className="field">
          <label className="field__label" htmlFor={`${id}-message`}>
            Message
          </label>
          <textarea
            id={`${id}-message`}
            className="textarea"
            rows={3}
            dir="auto"
            value={draft.message}
            aria-describedby={`${id}-count`}
            aria-invalid={marked('message') || undefined}
            onChange={(e) => edit({ message: e.target.value })}
          />
          <span id={`${id}-count`} className={`field__hint chat-count${draft.message.trim().length > MESSAGE_MAX ? ' chat-count--over' : ''}`}>
            <span>A short line from the assistant. Not a price, a diagnosis or a promise.</span>
            <span>{`${draft.message.length}/${MESSAGE_MAX}`}</span>
          </span>
          {refused !== null && refused.hits.length > 0 && (
            <div className="chat-hits" role="alert">
              <p>The guardrails stopped this message:</p>
              <ul>
                {refused.hits.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <Select<string>
          label="Show it after"
          value={String(draft.delay_seconds)}
          options={delayChoices(draft.delay_seconds).map((s) => ({ value: String(s), label: delayWords(s) }))}
          onChange={(v) => edit({ delay_seconds: Number(v) })}
        />
        <div className="field">
          <span className="field__label">When</span>
          <Segmented
            label="When"
            value={draft.hours}
            onChange={(hours) => edit({ hours })}
            options={[
              { value: 'any', label: 'Any time' },
              { value: 'office', label: 'Office hours only' },
            ]}
          />
          <span className="field__hint">{`Shows ${hoursWords(draft.hours)}.`}</span>
        </div>
        <Toggle checked={draft.enabled} onChange={(enabled) => edit({ enabled })} label="On" />

        {touched && issues.length > 0 && (
          <ul className="chat-issues small muted">
            {issues.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        )}
        {refused?.line && <Notice tone="error">{refused.line}</Notice>}
        <div className="chat-dialog__actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy} disabled={issues.length > 0}>
            {creating ? 'Create' : 'Save'}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

/** Delete, after asking: the trigger's numbers go with it. */
export function DeleteDialog({ trigger, store, onClose }: { trigger: ChatTrigger; store: ChatStore; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const remove = async (): Promise<void> => {
    setBusy(true);
    setLine(null);
    try {
      await store.remove(trigger.id);
      onClose();
    } catch (err) {
      setLine(err instanceof ApiError && err.code === 'not_found' ? saveError('not_found', '').line : "Couldn't delete. Try again.");
      setBusy(false);
    }
  };
  return (
    <Sheet open title={`Delete ${trigger.name}?`} onClose={onClose}>
      <div className="chat-dialog">
        <p className="chat-dialog__line">Delete this chat trigger? Its numbers go with it.</p>
        {line && <Notice tone="error">{line}</Notice>}
        <div className="chat-dialog__actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" busy={busy} onClick={() => void remove()}>
            Delete
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
