import type { DemoAllowlistEntry } from '@contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, errorMessage } from '../../lib/api';
import { clockTime, formatPhone, practiceToday, shortDate } from '../../lib/format';
import { Button, Card, Empty, Field, Notice, SectionLabel, Spinner } from '../../ui';
import { parseBatch, resultLine, shown, type BatchResult } from './numbers-model';
import './demo-numbers.css';

/** Newest first: the numbers a room just sent are the ones being checked. */
const newestFirst = (list: DemoAllowlistEntry[]): DemoAllowlistEntry[] => [...list].sort((a, b) => b.added_at.localeCompare(a.added_at) || a.phone.localeCompare(b.phone));

function addedLine(e: DemoAllowlistEntry): string {
  const at = new Date(e.added_at);
  return `Added ${shortDate(practiceToday(at), practiceToday())}, ${clockTime(e.added_at).toLowerCase()}`;
}

/**
 * Demo phone numbers (admins, fictional data only): the list the send gate texts and messages, and the screen's fast way
 * to fill it at a live demo, one field that takes a single number or a pasted batch. The time view answers admins only
 * and says whether the data is fictional, so a refusal or a real install draws nothing. A phone number is never put in
 * a log, the console or an error: only counts and the text the person typed, on the screen.
 */
export function DemoNumbersCard() {
  const [fictional, setFictional] = useState(false);
  const [entries, setEntries] = useState<DemoAllowlistEntry[] | null>(null);
  /** a load that failed for any reason but a refusal: the card says so and offers a Retry, it does not vanish */
  const [loadFailed, setLoadFailed] = useState(false);
  const alive = useRef(true);
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [result, setResult] = useState<{ line: string; tone: 'ok' | 'warn' | 'info' } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoadFailed(false);
    try {
      const v = await api('GET /api/demo/time');
      if (!alive.current || !v.fictional) return;
      setFictional(true);
      const g = await api('GET /api/gate');
      if (alive.current) setEntries(g.allowlist);
    } catch (err) {
      // 403 is "not an admin": nothing to show. Anything else is a blip, and a card that silently vanishes reads as gone
      if (err instanceof ApiError && err.status === 403) return;
      if (alive.current) setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  const add = async (): Promise<void> => {
    const batch = parseBatch(text);
    if (batch.numbers.length === 0 && batch.bad.length === 0) return;
    setAdding(true);
    setResult(null);
    const tally: BatchResult = { added: 0, listed: batch.duplicates, bad: [...batch.bad], failed: 0 };
    const keep = [...batch.badRaw];
    const listed = new Set((entries ?? []).map((e) => e.phone));
    // One at a time: each is its own request and its own transaction, and the answer carries the list as it stands
    for (const n of batch.numbers) {
      // Spotted here by its key to save the trip; the server still answers 409 for one this misses
      if (listed.has(n.key)) {
        tally.listed++;
        continue;
      }
      try {
        // As typed: the server is the one that says what a phone number is
        const view = await api('POST /api/gate/demo-allowlist', { body: { phone: n.phone, label: n.label } });
        tally.added++;
        setEntries(view.allowlist);
        for (const e of view.allowlist) listed.add(e.phone);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) tally.listed++;
        else if (err instanceof ApiError && err.status === 400) {
          tally.bad.push(shown(n.raw));
          keep.push(n.raw);
        } else {
          tally.failed++;
          keep.push(n.raw);
        }
      }
    }
    // What went in leaves the field; what did not stays there to fix or to try again
    setText(keep.join('\n'));
    setResult({ line: resultLine(tally), tone: tally.bad.length > 0 || tally.failed > 0 ? 'warn' : tally.added > 0 ? 'ok' : 'info' });
    setAdding(false);
  };

  const remove = async (phone: string): Promise<void> => {
    setRemoving(phone);
    setRemoveError(null);
    try {
      setEntries((await api('DELETE /api/gate/demo-allowlist/:phone', { params: { phone } })).allowlist);
    } catch (err) {
      // 404: it is already gone (removed in another tab), which is what was asked for
      if (err instanceof ApiError && err.status === 404) setEntries((list) => list && list.filter((e) => e.phone !== phone));
      else setRemoveError(errorMessage(err));
    } finally {
      setRemoving(null);
    }
  };

  const failure = (
    <Notice tone="error">
      <span>Couldn't load the demo phone numbers.</span>{' '}
      <Button small variant="secondary" onClick={() => void load()}>
        Retry
      </Button>
    </Notice>
  );
  // The time check itself failed: the card cannot tell yet whether it belongs here, so it is the error line alone
  if (!fictional && loadFailed) {
    return (
      <>
        <SectionLabel>Demo phone numbers</SectionLabel>
        <Card className="demo-numbers">{failure}</Card>
      </>
    );
  }
  if (!fictional) return null;
  return (
    <>
      <SectionLabel>Demo phone numbers</SectionLabel>
      <Card className="demo-numbers">
        <p className="demo-numbers__lead muted small">In demo mode the app texts and messages only the numbers listed here, and ignores texts from any other.</p>
        <Field
          label="Add numbers"
          multiline
          rows={4}
          value={text}
          onChange={setText}
          disabled={adding}
          autoComplete="off"
          placeholder={'+1 602 555 0123 Sam\n(602) 555-0124'}
          hint="One number, or a pasted list: one per line, or a comma between numbers. A name after a number is its label. US numbers need no +1."
        />
        <div>
          <Button variant="gold" className="demo-numbers__add" busy={adding} disabled={text.trim() === ''} onClick={() => void add()}>
            Add
          </Button>
        </div>
        {result && (
          <div role="status">
            <Notice tone={result.tone}>{result.line}</Notice>
          </div>
        )}
        {loadFailed ? (
          failure
        ) : entries === null ? (
          <Spinner />
        ) : entries.length === 0 ? (
          <Empty>Nothing listed yet. Add the numbers of the people in the room.</Empty>
        ) : (
          <ul className="demo-numbers__list">
            {newestFirst(entries).map((e) => (
              <li key={e.phone} className="demo-numbers__item">
                <div className="demo-numbers__who">
                  <strong>{formatPhone(e.phone)}</strong>
                  <span className="muted small">
                    {e.label} · {addedLine(e)}
                  </span>
                </div>
                <Button small variant="secondary" aria-label={`Remove ${formatPhone(e.phone)}`} busy={removing === e.phone} disabled={removing !== null} onClick={() => void remove(e.phone)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        {removeError && <Notice tone="error">{removeError}</Notice>}
      </Card>
    </>
  );
}
