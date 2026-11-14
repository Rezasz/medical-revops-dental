import { PERSONA_LIMITS, type AssistantSettings, type PersonaInput } from '@contracts';
import { useState, type ReactNode } from 'react';
import { Field } from '../../ui';
import { savePersona } from './api';
import { personaErrors } from './model';
import { personaOf, refusal, SaveRow, SetupSection, useDraft } from './PersonaForm';

type Greetings = PersonaInput['greetings'];
const FIELDS = ['text', 'chat', 'after_hours'] as const;

/** A phone bubble for the text greetings: what a patient reads in their messages. */
function Bubble({ children }: { children: string }) {
  return (
    <div className="su-preview" aria-label="Preview as a text message">
      <p className="su-bubble">{children}</p>
    </div>
  );
}

/** The website chat widget: a header strip and the greeting as the assistant's first message. */
function ChatWidget({ name, children }: { name: string; children: string }) {
  return (
    <div className="su-preview su-widget" aria-label="Preview in the website chat">
      <div className="su-widget__bar">{name}</div>
      <p className="su-widget__msg">{children}</p>
    </div>
  );
}

function Counter({ value, max }: { value: string; max: number }): ReactNode {
  return `${value.trim().length}/${max}`;
}

/** "What it says first" (#greetings): the text, chat and after-hours greetings, each with a preview and a counter. */
export function GreetingsForm({ saved, admin, onSaved }: { saved: AssistantSettings; admin: boolean; onSaved: (s: AssistantSettings) => void }) {
  const { draft, setDraft, dirty, reset } = useDraft<Greetings>(saved.greetings);
  const [server, setServer] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const local = Object.fromEntries(Object.entries(personaErrors({ ...personaOf(saved), greetings: draft })).filter(([k]) => k.startsWith('greetings.')));
  const errors: Partial<Record<string, string>> = { ...server, ...local };
  const change = (key: keyof Greetings, value: string): void => {
    setDraft({ ...draft, [key]: value });
    setServer({});
    setFailure(null);
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    try {
      const { settings } = await savePersona({ ...personaOf(saved), greetings: { text: draft.text.trim(), chat: draft.chat.trim(), after_hours: draft.after_hours.trim() } });
      reset(settings.greetings);
      setServer({});
      onSaved(settings);
    } catch (err) {
      const r = refusal(err, (p) => p.startsWith('greetings.'));
      setServer(r.fields);
      setFailure(r.message);
    } finally {
      setBusy(false);
    }
  };

  const labels: Record<(typeof FIELDS)[number], { label: string; hint: string }> = {
    text: { label: 'Text greeting', hint: 'SMS and WhatsApp. Must say it is a virtual assistant.' },
    chat: { label: 'Chat greeting', hint: 'Website chat. Must say it is a virtual assistant.' },
    after_hours: { label: 'After hours', hint: 'Sent when the practice is closed.' },
  };

  return (
    <SetupSection id="greetings" step="02" title="What it says first" sub="Greetings that say it is a virtual assistant, and what it says when you are closed." what="the greetings">
      {FIELDS.map((k) => (
        <div key={k} className="su-greeting">
          <Field
            label={labels[k].label}
            hint={
              <>
                {labels[k].hint} <span className="su-counter"><Counter value={draft[k]} max={PERSONA_LIMITS[k]} /></span>
              </>
            }
            error={errors[`greetings.${k}`]}
            value={draft[k]}
            onChange={(v) => change(k, v)}
            multiline
            rows={3}
            disabled={!admin}
          />
          {k === 'chat' ? <ChatWidget name={saved.name}>{draft[k]}</ChatWidget> : <Bubble>{draft[k]}</Bubble>}
        </div>
      ))}
      <SaveRow admin={admin} dirty={dirty} valid={Object.keys(local).length === 0} busy={busy} error={failure} onSave={() => void save()} />
    </SetupSection>
  );
}
