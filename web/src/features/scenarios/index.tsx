import { ArrowLeft } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { navRoleOf, type NavRole } from '../../app/nav';
import { Link, navigate } from '../../app/router';
import { useSession } from '../../app/session';
import { errorMessage } from '../../lib/api';
import { usePolling } from '../../lib/usePolling';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { Empty, Notice, Spinner } from '../../ui';
import { AssistantTabs } from '../assistant/AssistantTabs';
import { fetchActions, fetchGuardrailCards, fetchScenarios, updateScenario } from './api';
import { ScenarioEditor, type EditorContext } from './ScenarioEditor';
import { scenarioPath, ScenarioList } from './ScenarioList';
import type { ActionInfo, ScenarioListItem } from '@contracts';
import './scenarios.css';

/** The list and the editor sit side by side from this width; below it the list is the page and a scenario opens alone, read-only. */
export const SPLIT_QUERY = '(min-width: 768px)';

function useRole(): NavRole {
  const { me } = useSession();
  return me ? navRoleOf(me.user) : 'staff';
}

/** The assistant's first name, for "Asks for {name}": the diagram names a person, not the full name. */
const firstName = (full: string): string => full.trim().split(/\s+/)[0] ?? '';

/**
 * Scenarios (FD-37, design 19): what the assistant does in each situation and which Dentrix actions it may use. The list
 * on the left, the chosen scenario on the right with its Details and its live Diagram. Admins edit on a computer; staff
 * and phones read. `scenarioKey` is the path's `:key` (decoded), or undefined for the first scenario.
 */
export function ScenariosPage({ scenarioKey }: { scenarioKey?: string }) {
  const role = useRole();
  const admin = role === 'admin';
  const wide = useMediaQuery(SPLIT_QUERY);
  const list = usePolling(fetchScenarios, [], 30_000);
  const [actions, setActions] = useState<ActionInfo[]>([]);
  const [cards, setCards] = useState<{ title: string; team: string | null }[]>([]);
  const [creating, setCreating] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The action catalog and the guardrail cards the diagram names: each once. A failure leaves the picker or the diagram thinner, not the page broken.
  useEffect(() => {
    let current = true;
    fetchActions().then(
      (res) => current && setActions(res.actions),
      (err: unknown) => current && setNotice(errorMessage(err)),
    );
    fetchGuardrailCards().then(
      (res) => current && setCards(res.cards.filter((c) => c.on).map((c) => ({ title: c.title, team: c.team?.name ?? null }))),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  const scenarios = list.data?.scenarios ?? [];
  const teams = list.data?.teams ?? [];
  const humanName = firstName(list.data?.human_name ?? '');
  const ctx: EditorContext = useMemo(() => ({ teams, humanName, actions, cards, keys: scenarios.map((s) => s.key) }), [teams, humanName, actions, cards, scenarios]);

  const missing = scenarioKey !== undefined && list.data !== null && !scenarios.some((s) => s.key === scenarioKey);
  const selected: ScenarioListItem | null =
    scenarioKey !== undefined ? (scenarios.find((s) => s.key === scenarioKey) ?? null) : wide ? (scenarios[0] ?? null) : null;

  const upsert = (item: ScenarioListItem): void => {
    list.set((d) => (d ? { ...d, scenarios: d.scenarios.some((s) => s.key === item.key) ? d.scenarios.map((s) => (s.key === item.key ? item : s)) : [...d.scenarios, item] } : d));
    void list.refresh();
  };

  const toggle = async (s: ScenarioListItem, enabled: boolean) => {
    const { key, actions: _actions, runs_this_week: _runs, updated_at: _at, ...body } = s;
    setBusyKey(key);
    setNotice(null);
    try {
      upsert((await updateScenario(key, { ...body, enabled })).scenario);
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const panel = (
    <>
      {creating ? (
        <ScenarioEditor
          key="new"
          scenario={null}
          ctx={ctx}
          canEdit
          onCancelNew={() => setCreating(false)}
          onSaved={(item) => {
            setCreating(false);
            upsert(item);
            navigate(scenarioPath(item.key));
          }}
          onDeleted={() => undefined}
        />
      ) : selected ? (
        <ScenarioEditor
          key={selected.key}
          scenario={selected}
          ctx={ctx}
          canEdit={admin && wide}
          onCancelNew={() => undefined}
          onSaved={(item) => upsert(item)}
          onDeleted={() => {
            list.set((d) => (d ? { ...d, scenarios: d.scenarios.filter((s) => s.key !== selected.key) } : d));
            void list.refresh();
            navigate('/assistant/scenarios');
          }}
        />
      ) : missing ? (
        <Empty>
          There is no scenario with this key. <Link to="/assistant/scenarios">See every scenario</Link>.
        </Empty>
      ) : null}
    </>
  );

  return (
    <div className="sc">
      <header className="sc-head">
        <div className="sc-head__text">
          <p className="sc-eyebrow">AI assistant · Scenarios</p>
          <h1 className="sc-heading">
            Scena<span className="sc-heading__accent">rios</span>
          </h1>
          <p className="sc-lead">A scenario tells the assistant what to do in one situation, and which Dentrix actions it may use. Written in plain English.</p>
        </div>
        <div className="sc-head__side">
          <AssistantTabs role={role} />
        </div>
      </header>

      {list.error && <Notice tone="error">{list.error}</Notice>}
      {notice && <Notice tone="error">{notice}</Notice>}
      {!list.data && !list.error && <Spinner />}

      {list.data && scenarios.length === 0 && !creating && (
        <Empty>No scenarios yet.{admin && wide ? ' Add one to tell the assistant what to do in a situation.' : ''}</Empty>
      )}

      {list.data && wide && (
        <div className="sc-grid">
          <ScenarioList
            scenarios={scenarios}
            selectedKey={creating ? null : (selected?.key ?? null)}
            admin={admin}
            busyKey={busyKey}
            onToggle={(s, v) => void toggle(s, v)}
            {...(admin ? { onAdd: () => setCreating(true) } : {})}
          />
          <div className="sc-grid__panel">{panel}</div>
        </div>
      )}

      {list.data && !wide && scenarioKey === undefined && (
        <ScenarioList scenarios={scenarios} selectedKey={null} admin={false} busyKey={busyKey} onToggle={() => undefined} />
      )}

      {list.data && !wide && scenarioKey !== undefined && (
        <div className="sc-alone">
          <Link to="/assistant/scenarios" className="sc-back">
            <ArrowLeft size={15} aria-hidden />
            All scenarios
          </Link>
          {admin && <Notice>Edit scenarios on a computer.</Notice>}
          {panel}
        </div>
      )}
    </div>
  );
}
