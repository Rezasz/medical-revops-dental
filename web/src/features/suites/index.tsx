import { LANGUAGE_CHOICES, type CaseExpectations, type LanguageCode, type TestCase } from '@contracts';
import { Pencil, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { navRoleOf } from '../../app/nav';
import { useSession } from '../../app/session';
import { serverNow } from '../../lib/clock';
import { errorMessage } from '../../lib/api';
import { CHANNEL_LABELS } from '../../lib/format';
import { usePolling } from '../../lib/usePolling';
import { Button, Empty, Field, Notice, Tag } from '../../ui';
import { Sheet } from '../../ui/Sheet';
import { AssistantTabs } from '../assistant/AssistantTabs';
import { createSuite, deleteCase, fetchCases, fetchOptions, fetchSuites, updateCase } from './api';
import { CaseEditor, type TestOptions } from './CaseEditor';
import { runChip, type ChipTone } from './model';
import { RUNNING_POLL_MS, SuiteDetail } from './SuiteDetail';
import './suites.css';

const IDLE_POLL_MS = 15_000;

export const NO_SUITES = 'No suites yet. Save a Playground conversation as a test case, then group cases into a suite.';
export const NO_CASES = 'No test cases yet. In the Playground, play a conversation and choose Save as test case.';

const CHIP_CLASS: Record<ChipTone, string> = {
  success: 'ts-chip--success',
  danger: 'ts-chip--danger',
  warning: 'ts-chip--warning',
  muted: 'ts-chip--muted',
  accent: 'ts-chip--accent',
};

function NewSuite({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const [name, setName] = useState('');
  const [lang, setLang] = useState<LanguageCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const { suite } = await createSuite({ name: name.trim(), lang });
      onCreated(suite.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet open title="New suite" onClose={onClose}>
      <div className="ts-sheet">
        <Field label="Name" value={name} maxLength={80} onChange={setName} />
        <label className="field">
          <span className="field__label">Language</span>
          <select className="select" value={lang ?? ''} onChange={(e) => setLang(e.target.value === '' ? null : (e.target.value as LanguageCode))}>
            <option value="">Any language</option>
            {LANGUAGE_CHOICES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        {error && <Notice tone="error">{error}</Notice>}
        <Button block onClick={() => void create()} busy={busy} disabled={name.trim() === ''}>
          Create suite
        </Button>
      </div>
    </Sheet>
  );
}

function EditCase({ testCase, options, onClose, onSaved }: { testCase: TestCase; options: TestOptions | null; onClose: () => void; onSaved: () => void }) {
  const [title, setTitle] = useState(testCase.title);
  const [expect, setExpect] = useState<CaseExpectations>(testCase.expect);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = () => {
    if (window.confirm(`Delete the case "${testCase.title}"? It leaves every suite it is in.`)) void act(() => deleteCase(testCase.id));
  };
  return (
    <Sheet open title="Edit test case" onClose={onClose}>
      <div className="ts-sheet">
        <ol className="ts-inputs" aria-label="Patient messages">
          {testCase.inputs.map((m, i) => (
            <li key={i} dir="auto">
              {m}
            </li>
          ))}
        </ol>
        <CaseEditor
          title={title}
          expect={expect}
          options={options}
          onChange={(t, e) => {
            setTitle(t);
            setExpect(e);
          }}
        />
        {error && <Notice tone="error">{error}</Notice>}
        <div className="ts-actions-row">
          <Button onClick={() => void act(() => updateCase(testCase.id, { title: title.trim(), expect }))} busy={busy} disabled={title.trim() === ''}>
            Save case
          </Button>
          <Button variant="danger" onClick={remove} disabled={busy}>
            Delete
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/**
 * Tests (FD-42): saved Playground conversations as test cases, grouped into suites and replayed against the current
 * setup through the dry run. Admins build and run suites; everyone reads them and edits their own cases.
 */
export function TestsPage() {
  const { me } = useSession();
  const role = me ? navRoleOf(me.user) : 'staff';
  const admin = role === 'admin';
  const myId = me?.user.kind === 'staff' ? me.user.staff_id : null;

  const [anyRunning, setAnyRunning] = useState(false);
  const suites = usePolling(fetchSuites, [], anyRunning ? RUNNING_POLL_MS : IDLE_POLL_MS);
  const cases = usePolling(fetchCases, [], IDLE_POLL_MS);
  const options = usePolling(fetchOptions, [], 5 * 60_000);
  const [selected, setSelected] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<TestCase | null>(null);

  const list = suites.data?.suites ?? [];
  const running = list.some((s) => s.latest_run?.state === 'running');
  useEffect(() => setAnyRunning(running), [running]);
  const shown = list.find((s) => s.id === selected) ?? list[0] ?? null;
  const allCases = cases.data?.cases ?? [];
  const now = serverNow();

  const changed = () => {
    void suites.refresh();
    void cases.refresh();
  };

  return (
    <div className="ts">
      <header className="ts-head">
        <div className="ts-head__text">
          <p className="ts-eyebrow">AI Assistant · Tests</p>
          <h1 className="ts-heading">
            Prove it before it <span className="ts-heading__accent">goes live</span>
          </h1>
          <p className="ts-lead">Save Playground conversations as test cases, group them into suites and run them against the current setup. Nothing is sent or booked.</p>
        </div>
        <AssistantTabs role={role} />
      </header>

      {(suites.error ?? cases.error) && <Notice tone="error">{suites.error ?? cases.error}</Notice>}

      <div className="ts-layout">
        <aside className="ts-side">
          <div className="ts-side__head">
            <h2 className="section-label">Suites</h2>
            {admin && (
              <Button small onClick={() => setCreating(true)}>
                <Plus size={14} aria-hidden />
                New suite
              </Button>
            )}
          </div>
          {suites.data && list.length === 0 && <Empty>{NO_SUITES}</Empty>}
          <ul className="ts-suites">
            {list.map((s) => {
              const chip = runChip(s, suites.data?.fingerprint ?? '', now);
              const lang = LANGUAGE_CHOICES.find((l) => l.code === s.lang)?.name;
              return (
                <li key={s.id}>
                  <button type="button" className="ts-suite-card" aria-pressed={shown?.id === s.id} onClick={() => setSelected(s.id)}>
                    <span className="ts-suite-card__name" dir="auto">
                      {s.name}
                    </span>
                    <span className="ts-suite-card__meta">
                      {lang && <Tag tone="teal">{lang}</Tag>}
                      <span className="small muted">
                        {s.case_ids.length} {s.case_ids.length === 1 ? 'case' : 'cases'}
                      </span>
                    </span>
                    <span className={`ts-chip ${CHIP_CLASS[chip.tone]}`}>{chip.text}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          <h2 className="section-label ts-side__cases">All cases</h2>
          {cases.data && allCases.length === 0 && <Empty>{NO_CASES}</Empty>}
          <ul className="ts-cases">
            {allCases.map((c) => {
              const canEdit = admin || (myId !== null && c.created_by === myId);
              return (
                <li key={c.id} className="ts-case">
                  <div className="ts-case__text">
                    <span className="ts-case__title" dir="auto">
                      {c.title}
                    </span>
                    <span className="small muted">
                      {CHANNEL_LABELS[c.channel]} · {c.patient?.name ?? 'A new number'} · {c.inputs.length} {c.inputs.length === 1 ? 'message' : 'messages'}
                    </span>
                  </div>
                  {canEdit && (
                    <button type="button" className="icon-btn" aria-label={`Edit ${c.title}`} onClick={() => setEditing(c)}>
                      <Pencil size={15} aria-hidden />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </aside>

        <div className="ts-main">
          {shown && <SuiteDetail suite={shown} suites={list} cases={allCases} options={options.data} admin={admin} onChanged={changed} />}
        </div>
      </div>

      {creating && (
        <NewSuite
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setSelected(id);
            changed();
          }}
        />
      )}
      {editing && (
        <EditCase
          testCase={editing}
          options={options.data}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            changed();
          }}
        />
      )}
    </div>
  );
}
