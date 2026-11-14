import type { LanguageCode, LanguageStatus } from '@contracts';
import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { serverNow } from '../../lib/clock';
import { api, ApiError, errorMessage } from '../../lib/api';
import { Notice, Spinner, Tag, Toggle } from '../../ui';
import { gateText, refusalText, runLink, suiteChip } from './languages';
import { SetupSection } from './PersonaForm';

const LEAD = 'The assistant answers in the languages switched on. Any other language goes straight to the front office.';

/** One language's row: its name and code checks, the switch (admins) and the words under it. */
function Row({ s, admin, only, busy, now, onSwitch }: { s: LanguageStatus; admin: boolean; only: boolean; busy: boolean; now: Date; onSwitch: (on: boolean) => void }) {
  const link = runLink(s);
  const stays = admin && s.on && only;
  return (
    <li className="su-lang" aria-label={s.name}>
      <div className="su-lang__id">
        <span className="su-lang__name">{s.name}</span>
        <Tag tone={s.covered ? 'green' : 'muted'}>Code checks: {s.covered ? 'covered' : 'not yet'}</Tag>
      </div>
      <div className="su-lang__switch">
        {admin ? (
          <Toggle
            checked={s.on}
            disabled={busy || stays}
            onChange={onSwitch}
            label={
              <>
                <span className="sr-only">{s.name}: </span>
                {s.on ? 'On' : 'Off'}
              </>
            }
          />
        ) : (
          <span className="su-lang__state">{s.on ? 'On' : 'Off'}</span>
        )}
      </div>
      <div className="su-lang__body">
        <p className="su-lang__text">{gateText(s)}</p>
        {s.on && s.suites.length > 0 && (
          <ul className="su-lang__suites" aria-label={`${s.name} suites`}>
            {s.suites.map((x) => {
              const chip = suiteChip(x, now);
              return (
                <li key={x.id} className="su-lang__suite">
                  <span>{x.name}</span>
                  <Tag tone={chip.tone}>{chip.text}</Tag>
                </li>
              );
            })}
          </ul>
        )}
        {stays && <p className="su-note">One language stays on.</p>}
        {link && (
          <Link className="su-fix su-lang__link" to={link.path}>
            {link.label}
          </Link>
        )}
      </div>
    </li>
  );
}

/**
 * The languages the assistant answers in (spec §6.6 "Setup", plan FD-43): admins switch one on when the server's gate
 * clears it, and off while one stays on; staff read. A refused switch springs back and says why.
 */
export function Languages({ admin, now = serverNow(), onChanged }: { admin: boolean; now?: Date; onChanged: () => void }) {
  const [languages, setLanguages] = useState<LanguageStatus[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api('GET /api/assistant/languages').then(
      (r) => live && setLanguages(r.languages),
      (err: unknown) => live && setLoadError(errorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  const toggle = async (code: LanguageCode, on: boolean): Promise<void> => {
    setBusy(true);
    setRefusal(null);
    try {
      const r = await api('PUT /api/assistant/languages', { body: { code, on } });
      setLanguages(r.languages);
      onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'language_gate') {
        // The 409 names the reason and the suite's id; the names and counts to say it with come from a fresh read.
        try {
          const fresh = (await api('GET /api/assistant/languages')).languages;
          setLanguages(fresh);
          setRefusal(refusalText(fresh.find((s) => s.code === code)));
        } catch {
          setRefusal('That language can’t be switched on yet.');
        }
      } else if (err instanceof ApiError && err.status === 409 && err.code === 'last_language') {
        setRefusal('One language stays on.');
      } else {
        setRefusal(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <SetupSection id="languages" step="03" title="Languages" sub={LEAD} what="the languages">
      {refusal && <Notice tone="error">{refusal}</Notice>}
      {languages === null ? (
        loadError ? <Notice tone="error">The languages could not load: {loadError}</Notice> : <Spinner />
      ) : (
        <ul className="su-langs" aria-label="Languages">
          {languages.map((s) => (
            <Row key={s.code} s={s} admin={admin} only={languages.filter((x) => x.on).length === 1} busy={busy} now={now} onSwitch={(on) => void toggle(s.code, on)} />
          ))}
        </ul>
      )}
    </SetupSection>
  );
}
