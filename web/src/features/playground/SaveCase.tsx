import { CASE_MAX_INPUTS, TITLE_MAX, suggestExpectations, type CaseExpectations, type PlaygroundMessage, type PlaygroundSession, type PlaygroundTurn, type TestSuiteView } from '@contracts';
import { useEffect, useState } from 'react';
import { Link } from '../../app/router';
import { errorMessage } from '../../lib/api';
import { Button, Notice } from '../../ui';
import { Sheet } from '../../ui/Sheet';
import { CaseEditor, type TestOptions } from '../suites/CaseEditor';
import { fetchOptions, fetchSuites, saveCase } from '../suites/api';
// Its styles live with the Tests page's (ts-*), so the Playground's stylesheet is untouched.
import '../suites/suites.css';

export const TOO_MANY_MESSAGES = `Test cases hold at most ${CASE_MAX_INPUTS} patient messages.`;

/** The case's first title: the patient's first message, cut to the title's limit. */
export function firstTitle(messages: readonly PlaygroundMessage[]): string {
  return (messages.find((m) => m.direction === 'in')?.body ?? '').trim().slice(0, TITLE_MAX);
}

/**
 * Save as test case (FD-42): the open session's patient messages become a case whose expectations start from what this
 * session's turns did. Admins may file it into a suite at once.
 */
export function SaveCase({ session, messages, turns, admin, onClose }: {
  session: PlaygroundSession;
  messages: PlaygroundMessage[];
  turns: PlaygroundTurn[];
  admin: boolean;
  onClose: () => void;
}) {
  const inputs = messages.filter((m) => m.direction === 'in').length;
  const tooMany = inputs > CASE_MAX_INPUTS;
  const [title, setTitle] = useState(() => firstTitle(messages));
  const [expect, setExpect] = useState<CaseExpectations>(() => suggestExpectations(turns.map((t) => ({ reply: null, steps: t.steps }))));
  const [options, setOptions] = useState<TestOptions | null>(null);
  const [suites, setSuites] = useState<TestSuiteView[]>([]);
  const [suiteId, setSuiteId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchOptions().then(
      (o) => alive && setOptions(o),
      (err: unknown) => alive && setError(errorMessage(err)),
    );
    if (admin)
      fetchSuites().then(
        (s) => alive && setSuites(s.suites),
        (err: unknown) => alive && setError(errorMessage(err)),
      );
    return () => {
      alive = false;
    };
  }, [admin]);

  const save = async () => {
    setBusy(true);
    try {
      await saveCase({ session_id: session.id, title: title.trim(), expect, ...(admin && suiteId !== null ? { suite_id: suiteId } : {}) });
      setSaved(true);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open title="Save as test case" onClose={onClose}>
      <div className="ts-sheet">
        {saved ? (
          <>
            <Notice tone="ok">
              Saved. It is on the <Link to="/assistant/tests">Tests</Link> page.
            </Notice>
            <Button block variant="secondary" onClick={onClose}>
              Close
            </Button>
          </>
        ) : (
          <>
            <p className="small muted">
              {inputs} patient {inputs === 1 ? 'message' : 'messages'} will be replayed. The expectations start from what this conversation did.
            </p>
            {tooMany && <Notice tone="warn">{TOO_MANY_MESSAGES}</Notice>}
            <CaseEditor
              title={title}
              expect={expect}
              options={options}
              onChange={(t, e) => {
                setTitle(t);
                setExpect(e);
              }}
              afterTitle={
                admin && (
                  <label className="field">
                    <span className="field__label">Suite</span>
                    <select className="select" value={suiteId === null ? '' : String(suiteId)} onChange={(e) => setSuiteId(e.target.value === '' ? null : Number(e.target.value))}>
                      <option value="">None</option>
                      {suites.map((s) => (
                        <option key={s.id} value={String(s.id)}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )
              }
            />
            {error && <Notice tone="error">{error}</Notice>}
            <Button block onClick={() => void save()} busy={busy} disabled={tooMany || title.trim() === ''}>
              Save case
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}
