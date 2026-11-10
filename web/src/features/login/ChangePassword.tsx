import { KeyRound } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { PRACTICE_NAME, PRODUCT_NAME } from '../../app/brand';
import { BrandMark } from '../../app/BrandMark';
import { useSession } from '../../app/session';
import { api } from '../../lib/api';
import { Button, Card, Field, Notice, useAction } from '../../ui';
import './login.css';

/** The server refuses shorter ones too; checked here only to say so before a round trip. */
const MIN_LENGTH = 12;
/** bcrypt reads only the first 72 bytes, so the server refuses longer passwords (too_long). */
const MAX_BYTES = 72;

/** What is wrong with a new password, said before a round trip; the server checks it again. */
export function newPasswordError(next: string): string | undefined {
  if (next !== '' && [...next].length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;
  if (new TextEncoder().encode(next).length > MAX_BYTES) {
    return 'Too long: use at most 72 bytes, about 72 plain letters and fewer with accents or emoji.';
  }
  return undefined;
}

/**
 * Shown instead of the app while the member holds a temporary password (MeResponse.must_change): the server answers
 * nothing else until it is replaced (403 password_change_required).
 */
export function ChangePasswordPage() {
  const { me, refresh, signOut } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');

  const change = useAction(async () => {
    await api('POST /api/auth/password', { body: { current_password: current, new_password: next } });
    await refresh();
  });

  const problem = newPasswordError(next);
  const mismatch = again !== '' && again !== next;
  const canSubmit = current !== '' && next !== '' && !problem && again === next;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) void change.run();
  };

  return (
    <main className="login">
      <div className="login__brand">
        <BrandMark size={56} />
        <p className="login__product">{PRODUCT_NAME}</p>
        <p className="login__practice muted">{PRACTICE_NAME}</p>
      </div>
      <Card className="login__card">
        <form className="stack" onSubmit={submit}>
          <div className="login__welcome">
            <h1>Choose your password</h1>
            <span className="muted">{me?.name ? `${me.name}, you` : 'You'} signed in with a temporary password. Replace it to continue.</span>
          </div>
          <Field label="Temporary password" type="password" value={current} onChange={setCurrent} autoComplete="current-password" />
          <Field
            label="New password"
            type="password"
            value={next}
            onChange={setNext}
            autoComplete="new-password"
            error={problem}
            hint={`At least ${MIN_LENGTH} characters, without your email address.`}
          />
          <Field
            label="New password again"
            type="password"
            value={again}
            onChange={setAgain}
            autoComplete="new-password"
            error={mismatch ? 'The two passwords differ.' : undefined}
          />
          {change.error && <Notice tone="error">{change.error}</Notice>}
          <button type="submit" className="btn btn--block" disabled={!canSubmit || change.busy}>
            <KeyRound size={16} aria-hidden />
            {change.busy ? 'Saving…' : 'Save and continue'}
          </button>
          <div className="login__alternatives">
            <Button variant="ghost" onClick={() => void signOut()}>
              Sign out
            </Button>
          </div>
        </form>
      </Card>
    </main>
  );
}
