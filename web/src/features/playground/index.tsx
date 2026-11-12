import type { PatientListItem, PlaygroundOpener, PlaygroundSession } from '@contracts';
import { RotateCcw, Search, Send, Trash2, UserRound, X } from 'lucide-react';
import { useEffect, useReducer, useRef, useState, type KeyboardEvent } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSearch } from '../../app/router';
import { useSession } from '../../app/session';
import { serverNow } from '../../lib/clock';
import { errorMessage } from '../../lib/api';
import { clockTime, formatPhone } from '../../lib/format';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Sheet } from '../../ui/Sheet';
import { Button, Notice } from '../../ui';
import { AssistantTabs } from '../assistant/AssistantTabs';
import { fetchScenarios } from '../scenarios/api';
import { createSession, deleteSession, fetchOpeners, fetchSession, fetchSessions, searchPatients, sendMessage } from './api';
import { Conversation } from './Conversation';
import { SaveCase } from './SaveCase';
import { CHANNEL_OPTIONS } from './labels';
import { composerOf, initialPage, needsNewSession, openersScenario, reduce, shownTurn, startOverOf, type Setup } from './session';
import { Trace } from './Trace';
import './playground.css';

/** From this width the trace is a pane beside the conversation; below it, a bottom sheet. playground.css matches it. */
const TRACE_PANE_QUERY = '(min-width: 768px)';
const BODY_MAX = 1600;
const SEARCH_PAUSE_MS = 300;
const SEARCH_MIN = 2;

const channelLabel = (c: PlaygroundSession['channel']): string => CHANNEL_OPTIONS.find((o) => o.value === c)?.label ?? c;
const sessionLabel = (s: PlaygroundSession): string => `${clockTime(s.created_at)} · ${channelLabel(s.channel)} · ${s.patient?.name ?? 'A new number'}`;

/** "Play as": a patient from the mirror (FD-19's search), or a new number on file nowhere. */
function PlayAs({ value, onChange }: { value: Setup['patient']; onChange: (p: Setup['patient']) => void }) {
  const [searching, setSearching] = useState(false);
  const [text, setText] = useState('');
  const [results, setResults] = useState<PatientListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const term = text.trim();

  useEffect(() => {
    if (!searching || term.length < SEARCH_MIN) {
      setResults(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      searchPatients(term).then(
        (res) => {
          if (!alive) return;
          setResults(res.patients);
          setError(null);
        },
        (err: unknown) => {
          if (alive) setError(errorMessage(err));
        },
      );
    }, SEARCH_PAUSE_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [term, searching]);

  if (value && !searching) {
    return (
      <div className="pg-player">
        <span className="pg-player__chosen">
          <UserRound size={15} aria-hidden />
          <strong dir="auto">{value.name}</strong>
        </span>
        <Button small variant="secondary" onClick={() => setSearching(true)}>
          Change
        </Button>
        <Button small variant="ghost" onClick={() => onChange(null)}>
          A new number
        </Button>
      </div>
    );
  }
  return (
    <div className="pg-player">
      {searching ? (
        <div className="pg-player__search">
          <div className="pg-search">
            <Search size={15} aria-hidden />
            <input type="search" aria-label="Search patients by name or phone" placeholder="Search a patient" value={text} autoFocus onChange={(e) => setText(e.target.value)} />
          </div>
          <button type="button" className="icon-btn" aria-label="Close the search" onClick={() => setSearching(false)}>
            <X size={16} aria-hidden />
          </button>
          {error && <Notice tone="error">{error}</Notice>}
          {results && (
            <ul className="pg-player__results">
              {results.length === 0 && <li className="small muted">No patients match.</li>}
              {results.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="pg-player__result"
                    onClick={() => {
                      onChange({ id: p.id, name: `${p.first_name} ${p.last_name}` });
                      setSearching(false);
                      setText('');
                    }}
                  >
                    <strong dir="auto">
                      {p.first_name} {p.last_name}
                    </strong>
                    <span className="small muted">{formatPhone(p.phone) || p.email || 'No phone'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          <span className="pg-player__chosen">
            <UserRound size={15} aria-hidden />
            <strong>A new number</strong>
          </span>
          <Button small variant="secondary" onClick={() => setSearching(true)}>
            Pick a patient
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * The Playground (spec §6.6, FD-34): staff play a patient on a channel, each message runs as FD-30's dry run, and the
 * trace shows what the assistant did. Nothing is sent, booked or saved outside the playground. `?scenario=<key>` starts
 * from that scenario's openers.
 */
export function PlaygroundPage() {
  const { me } = useSession();
  const role = me ? navRoleOf(me.user) : 'staff';
  const scenarioKey = useSearch().get('scenario');
  const wide = useMediaQuery(TRACE_PANE_QUERY);
  const [state, dispatch] = useReducer(reduce, initialPage);
  const [saving, setSaving] = useState(false);
  const [setup, setSetup] = useState<Setup>({ channel: 'sms', patient: null });
  const [openers, setOpeners] = useState<PlaygroundOpener[]>([]);
  const [recent, setRecent] = useState<PlaygroundSession[]>([]);
  const [draft, setDraft] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The open session as of the last render, for the calls that run after an await.
  const sessionRef = useRef<PlaygroundSession | null>(null);
  sessionRef.current = state.session;

  // A reopened session shows its own scenario's openers, not the address's.
  const openersKey = openersScenario(state.session, scenarioKey);
  useEffect(() => {
    // A response that arrives after the key changed is dropped: the general openers must not replace a scenario's own.
    let current = true;
    fetchOpeners(openersKey).then(
      (res) => current && setOpeners(res.openers),
      (err: unknown) => current && setNotice(errorMessage(err)),
    );
    return () => {
      current = false;
    };
  }, [openersKey]);

  // Scenario titles, once: the trace header names a scenario by its title, not its key. Until they load, it shows the key.
  const [titles, setTitles] = useState<Record<string, string>>({});
  useEffect(() => {
    let current = true;
    fetchScenarios().then(
      (res) => current && setTitles(Object.fromEntries(res.scenarios.map((s) => [s.key, s.title]))),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  const refreshRecent = () =>
    fetchSessions().then(
      (res) => {
        setRecent(res.sessions);
        return res.sessions;
      },
      (err: unknown) => {
        setNotice(errorMessage(err));
        return [] as PlaygroundSession[];
      },
    );

  const open = async (id: number) => {
    try {
      const res = await fetchSession(id);
      dispatch({ type: 'loaded', ...res });
      setSetup({ channel: res.session.channel, patient: res.session.patient });
      setNotice(null);
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  // The newest session comes back on load, unless the page was opened from a scenario (a fresh start).
  useEffect(() => {
    void refreshRecent().then((sessions) => {
      const newest = sessions[0];
      if (newest && !scenarioKey) void open(newest.id);
    });
    // Once, on load.
  }, []);

  const start = async (body: Parameters<typeof createSession>[0]): Promise<PlaygroundSession | null> => {
    try {
      const { session } = await createSession(body);
      dispatch({ type: 'loaded', session, messages: [], turns: [] });
      setNotice(null);
      void refreshRecent();
      return session;
    } catch (err) {
      setNotice(errorMessage(err));
      return null;
    }
  };

  const composer = composerOf(state);

  const send = async (text: string) => {
    const body = text.trim();
    if (!body || !composer.canSend || busy) return;
    setBusy(true);
    try {
      let session = sessionRef.current;
      if (needsNewSession(session, setup)) {
        session = await start({ channel: setup.channel, patient_id: setup.patient?.id ?? null, scenario_key: scenarioKey });
        if (!session) return;
      }
      setDraft('');
      dispatch({ type: 'sending', body, at: serverNow().toISOString() });
      try {
        const res = await sendMessage((session as PlaygroundSession).id, body);
        dispatch({ type: 'turn', ...res });
      } catch (err) {
        dispatch({ type: 'failed', error: errorMessage(err) });
      }
    } finally {
      setBusy(false);
    }
  };

  const startOver = async () => {
    const from = state.session ? startOverOf(state.session) : { channel: setup.channel, patient_id: setup.patient?.id ?? null, scenario_key: scenarioKey };
    setSheetOpen(false);
    dispatch({ type: 'start_over' });
    await start(from);
  };

  const remove = async () => {
    const s = state.session;
    if (!s) return;
    try {
      await deleteSession(s.id);
      dispatch({ type: 'start_over' });
      setSheetOpen(false);
      void refreshRecent();
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  // A new channel or player plays from a fresh thread: the next message starts its session.
  const changeSetup = (next: Setup) => {
    setSetup(next);
    if (needsNewSession(state.session, next)) dispatch({ type: 'start_over' });
  };

  const onTrace = (turnId: number) => {
    dispatch({ type: 'select', turnId });
    if (!wide) setSheetOpen(true);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(draft);
    }
  };

  const turn = shownTurn(state);
  const patientName = state.session?.patient?.name ?? null;
  const channel = state.session?.channel ?? setup.channel;

  return (
    <div className={`pg ${wide ? 'pg--split' : ''}`}>
      <div className="pg__head">
        <p className="pg__lede">Play the patient. Try a few wordings before anything goes live.</p>
        <AssistantTabs role={role} />
      </div>

      <section className="card pg-setup" aria-label="Setup">
        <div className="pg-setup__row">
          <div className="pg-channels" role="group" aria-label="Channel">
            {CHANNEL_OPTIONS.map(({ value, label, icon: Icon }) => (
              <button key={value} type="button" aria-pressed={setup.channel === value} onClick={() => changeSetup({ ...setup, channel: value })}>
                <Icon size={15} aria-hidden />
                {label}
              </button>
            ))}
          </div>
          <div className="pg-setup__play">
            <span className="pg-setup__label">Play as</span>
            <PlayAs value={setup.patient} onChange={(patient) => changeSetup({ ...setup, patient })} />
          </div>
          <div className="ts-save-open">
            <Button small variant="secondary" disabled={!state.session || state.turns.length === 0 || state.running} onClick={() => setSaving(true)}>
              Save as test case
            </Button>
          </div>
        </div>
        {recent.length > 0 && (
          <label className="pg-setup__recent">
            <span className="pg-setup__label">Recent</span>
            <select
              className="select"
              value={state.session ? String(state.session.id) : ''}
              onChange={(e) => {
                const id = Number(e.target.value);
                if (id > 0) void open(id);
              }}
            >
              <option value="">{state.session ? 'Choose a session' : 'A new session'}</option>
              {recent.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {sessionLabel(s)}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>

      {notice && <Notice tone="error">{notice}</Notice>}

      <div className="pg__panes">
        <section className="card pg-chat" aria-label="Conversation">
          <div className="pg-chat__head">
            <div>
              <h2 className="pg-chat__title">You are the patient</h2>
              <p className="small muted">Same scenarios, guardrails and tone as real patients. Nothing is sent, booked or saved.</p>
            </div>
            <div className="pg-chat__actions">
              {state.session && (
                <button type="button" className="icon-btn" aria-label="Delete this session" onClick={() => void remove()}>
                  <Trash2 size={16} aria-hidden />
                </button>
              )}
              <Button small variant="secondary" onClick={() => void startOver()} disabled={busy || state.running}>
                <RotateCcw size={14} aria-hidden />
                Start over
              </Button>
            </div>
          </div>
          <Conversation channel={channel} messages={state.messages} typing={composer.typing} selectedTurn={turn?.id ?? null} onTrace={onTrace} />
          <div className="pg-chat__foot">
            {composer.notice && <Notice tone="warn">{composer.notice}</Notice>}
            {state.error && <Notice tone="error">{state.error}</Notice>}
            {openers.length > 0 && (
              <div className="pg-openers" aria-label="Suggested openers">
                {openers.map((o) => (
                  <button key={o.text} type="button" className="pg-opener" lang={o.lang} disabled={!composer.canSend || busy} onClick={() => void send(o.text)}>
                    {o.text}
                  </button>
                ))}
              </div>
            )}
            <div className="composer">
              <textarea
                className="composer__input"
                aria-label="Message as the patient"
                placeholder="Type as a patient and press Enter"
                rows={1}
                maxLength={BODY_MAX}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKey}
              />
              <Button onClick={() => void send(draft)} disabled={!composer.canSend || busy || draft.trim() === ''}>
                <Send size={15} aria-hidden />
                Send
              </Button>
            </div>
          </div>
        </section>

        {wide && (
          <section className="card pg-trace-pane" aria-label="Trace">
            <h2 className="section-label">What it did, step by step</h2>
            <Trace key={turn?.id ?? 0} turn={turn} patientName={patientName} titles={titles} />
          </section>
        )}
      </div>

      {!wide && (
        <Sheet open={sheetOpen && turn !== null} title="What it did, step by step" onClose={() => setSheetOpen(false)}>
          <Trace key={turn?.id ?? 0} turn={turn} patientName={patientName} titles={titles} />
        </Sheet>
      )}
      {saving && state.session && (
        <SaveCase session={state.session} messages={state.messages} turns={state.turns} admin={role === 'admin'} onClose={() => setSaving(false)} />
      )}
    </div>
  );
}
