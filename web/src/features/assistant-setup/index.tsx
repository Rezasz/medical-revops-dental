import type { AssistantSettings, PracticeProfile, SetupScore } from '@contracts';
import { useCallback, useEffect, useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { ADMIN_ROUTES, STAFF_ROUTES } from '../../app/routes';
import { useSession } from '../../app/session';
import { serverNow } from '../../lib/clock';
import { errorMessage } from '../../lib/api';
import { Notice, Spinner, Toast } from '../../ui';
import { AssistantTabs } from '../assistant/AssistantTabs';
import { fetchProfile, fetchScore, fetchSettings } from './api';
import { GreetingsForm } from './GreetingsForm';
import { Languages } from './Languages';
import { PersonaForm } from './PersonaForm';
import { PracticeForm } from './PracticeForm';
import { ScoreCard } from './ScoreCard';
import './setup.css';

const goTo = (id: string): void => {
  document.getElementById(id)?.scrollIntoView({ block: 'start' });
  try {
    window.history.replaceState(null, '', `#${id}`);
  } catch {
    // The jump still happened.
  }
};

/**
 * The assistant's setup (spec §6.6, plan FD-40, design 23): the setup score and what is missing, who the assistant is,
 * what it says first, its languages (admins switch them, gated by FD-43) and the practice's details. Admins edit; staff read.
 * `now` is the clock the holidays are greyed against.
 */
export function AssistantSetupPage({ now = serverNow() }: { now?: Date }) {
  const { me } = useSession();
  const role = me ? navRoleOf(me.user) : 'staff';
  const admin = role === 'admin';
  // A fix link shows only when this role's build has its page.
  const patterns = (admin ? ADMIN_ROUTES : STAFF_ROUTES).map((r) => r.pattern);

  const [settings, setSettings] = useState<AssistantSettings | null>(null);
  const [profile, setProfile] = useState<PracticeProfile | null>(null);
  const [score, setScore] = useState<SetupScore | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const refreshScore = useCallback(() => {
    fetchScore().then(
      (s) => {
        setScore(s);
        setScoreError(null);
      },
      (err: unknown) => setScoreError(errorMessage(err)),
    );
  }, []);

  useEffect(() => {
    let live = true;
    fetchSettings().then(
      (r) => live && setSettings(r.settings),
      (err: unknown) => live && setLoadError(errorMessage(err)),
    );
    fetchProfile().then(
      (r) => live && setProfile(r.profile),
      (err: unknown) => live && setLoadError(errorMessage(err)),
    );
    refreshScore();
    return () => {
      live = false;
    };
  }, [refreshScore]);

  // Arriving with #who, #greetings, #languages or #practice (a fix link from elsewhere) lands on that section.
  const ready = settings !== null && profile !== null;
  useEffect(() => {
    if (!ready) return;
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }, [ready]);

  const saved = (): void => {
    setToast('Saved');
    refreshScore();
  };

  return (
    <div className="su">
      <header className="su-head">
        <div className="su-head__text">
          <p className="su-eyebrow">AI assistant · Setup{score ? ` · ${score.score}/${score.max}` : ''}</p>
          <h1 className="su-heading">
            Teach <span className="su-heading__accent">your assistant</span>
          </h1>
          <p className="su-lead">Who it is, what it says first and when you&rsquo;re open. The score lists what&rsquo;s still missing.</p>
        </div>
        <AssistantTabs role={role} />
      </header>

      <ScoreCard score={score} patterns={patterns} onGo={goTo} error={scoreError} />

      {!ready ? (
        loadError ? <Notice tone="error">The setup could not load: {loadError}</Notice> : <Spinner />
      ) : (
        <>
          <PersonaForm saved={settings} admin={admin} onSaved={(s) => { setSettings(s); saved(); }} />
          <GreetingsForm saved={settings} admin={admin} onSaved={(s) => { setSettings(s); saved(); }} />
          <Languages admin={admin} now={now} onChanged={saved} />
          <PracticeForm saved={profile} admin={admin} now={now} onSaved={(p) => { setProfile(p); saved(); }} />
        </>
      )}
      {toast && <Toast onClose={() => setToast(null)}>{toast}</Toast>}
    </div>
  );
}
