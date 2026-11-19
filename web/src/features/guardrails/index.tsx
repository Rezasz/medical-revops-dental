import type { CustomGuardrailBody, GuardrailCardView, GuardrailsResponse } from '@contracts';
import { useEffect, useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { errorMessage } from '../../lib/api';
import { Notice, Spinner, Tag } from '../../ui';
import { AssistantTabs } from '../assistant/AssistantTabs';
import { addCustom, deleteCustom, fetchGuardrails, resetRule, saveCustom, saveRule, switchGuardrail } from './api';
import { CardGrid } from './CardGrid';
import { CustomCards } from './CustomCards';
import { codeChecks, leadLine, type CodeCheck } from './model';
import { TryPhrase } from './TryPhrase';
import './guardrails.css';

function CheckList({ title, checks }: { title: string; checks: CodeCheck[] }) {
  return (
    <div className="gr-checks__list">
      <h3 className="section-label">{title}</h3>
      <ul>
        {checks.map((c) => (
          <li key={c.label} className="gr-checks__item">
            <span>{c.label}</span>
            <span className="gr-checks__langs">
              {c.langs.map((l) => (
                <Tag key={l} tone="teal">
                  {l}
                </Tag>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The Guardrails screen (spec §6.6, plan FD-38): Try a phrase, the cards, and the checks that run in code. */
export function GuardrailsPage() {
  const { me } = useSession();
  const role = me ? navRoleOf(me.user) : 'staff';
  const admin = role === 'admin';
  const [data, setData] = useState<GuardrailsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchGuardrails().then(
      (d) => live && setData(d),
      (err: unknown) => live && setLoadError(errorMessage(err)),
    );
    return () => {
      live = false;
    };
  }, []);

  const setOn = (id: string, on: boolean) =>
    setData((d) => (d ? { ...d, cards: d.cards.map((c) => (c.id === id ? { ...c, on } : c)) } : d));

  // The switch moves at once; a refusal puts it back and says why.
  const onSwitch = async (id: string, on: boolean) => {
    setSwitchError(null);
    setBusy(id);
    setOn(id, on);
    try {
      const { card } = await switchGuardrail(id, on);
      setData((d) => (d ? { ...d, cards: d.cards.map((c) => (c.id === id ? card : c)) } : d));
    } catch (err) {
      setOn(id, !on);
      setSwitchError(`The switch was not saved: ${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  };

  // FD-168: each edit replaces what it changed with the server's answer; a refusal throws to the editor, which says why.
  const putCard = (card: GuardrailCardView) => setData((d) => (d ? { ...d, cards: d.cards.map((c) => (c.id === card.id ? card : c)) } : d));
  const onSaveRule = async (id: string, rule: string) => putCard((await saveRule(id, rule)).card);
  const onResetRule = async (id: string) => putCard((await resetRule(id)).card);
  const onAdd = async (body: CustomGuardrailBody) => {
    const { custom } = await addCustom(body);
    setData((d) => (d ? { ...d, custom: [...d.custom, custom] } : d));
  };
  const onSaveCustom = async (id: string, body: CustomGuardrailBody) => {
    const { custom } = await saveCustom(id, body);
    setData((d) => (d ? { ...d, custom: d.custom.map((c) => (c.id === id ? custom : c)) } : d));
  };
  const onDelete = async (id: string) => {
    await deleteCustom(id);
    setData((d) => (d ? { ...d, custom: d.custom.filter((c) => c.id !== id) } : d));
  };

  const checks = data ? codeChecks(data.languages, data.human_name) : null;

  return (
    <div className="gr">
      <header className="gr-head">
        <div className="gr-head__text">
          <p className="gr-eyebrow">AI assistant · Guardrails</p>
          <h1 className="gr-heading">
            Rules it never <span className="gr-heading__accent">breaks</span>
          </h1>
          {data && <p className="gr-lead">{leadLine(data.languages)}</p>}
        </div>
        <AssistantTabs role={role} />
      </header>

      {!data ? (
        loadError ? <Notice tone="error">Guardrails could not load: {loadError}</Notice> : <Spinner />
      ) : (
        <>
          <TryPhrase cards={data.cards} />
          {switchError && <Notice tone="error">{switchError}</Notice>}
          <CardGrid
            cards={data.cards}
            admin={admin}
            busy={busy}
            onSwitch={(id, on) => void onSwitch(id, on)}
            onSaveRule={onSaveRule}
            onResetRule={onResetRule}
          />
          <CustomCards
            custom={data.custom}
            teams={data.teams}
            max={data.max_custom}
            admin={admin}
            onAdd={onAdd}
            onSave={onSaveCustom}
            onDelete={onDelete}
          />
          <p className="gr-held">
            {data.held_this_week} {data.held_this_week === 1 ? 'reply' : 'replies'} held by the outbound checks this week.
          </p>
          {checks && (
            <section className="card gr-checks" aria-label="Checked in code">
              <h2 className="gr-checks__title">Checked in code</h2>
              <div className="gr-checks__lists">
                <CheckList title="On the way in" checks={checks.in} />
                <CheckList title="On the way out" checks={checks.out} />
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
