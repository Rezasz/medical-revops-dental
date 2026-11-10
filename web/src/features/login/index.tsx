import { Lock } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { PRACTICE_NAME, PRODUCT_NAME } from '../../app/brand';
import { BrandMark } from '../../app/BrandMark';
import { useSession } from '../../app/session';
import { api } from '../../lib/api';
import { Card, Field, Notice, useAction } from '../../ui';
import './login.css';

/** Email and password first; the WhatsApp PIN and the owner's break-glass sign-in are secondary. */
type Mode = 'staff' | 'pin' | 'owner';

/** Four boxes drawn over one real input, so autofill, paste and the numeric keypad keep working. */
function PinField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        PIN
      </label>
      <div className="pin">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={`pin__box ${focused && i === Math.min(value.length, 3) ? 'pin__box--active' : ''}`} aria-hidden>
            {value[i] ? '●' : ''}
          </span>
        ))}
        <input
          id={id}
          className="pin__input"
          type="password"
          inputMode="numeric"
          maxLength={4}
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          autoComplete="one-time-code"
        />
      </div>
      <span className="field__hint">Your PIN comes by WhatsApp from the practice number. Ask the admin for a new one.</span>
    </div>
  );
}

function PhoneField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        WhatsApp number
      </label>
      <div className="phone-field">
        <span className="phone-field__prefix" aria-hidden>
          +1
        </span>
        <input
          id={id}
          type="tel"
          inputMode="tel"
          placeholder="602 555 0123"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="tel"
        />
      </div>
      <span className="field__hint">Ten digits, no country code. For another country, start with +.</span>
    </div>
  );
}

export function LoginPage() {
  const { refresh } = useSession();
  const [mode, setMode] = useState<Mode>('staff');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [pin, setPin] = useState('');

  const login = useAction(async () => {
    if (mode === 'staff') await api('POST /api/auth/staff/login', { body: { email: email.trim(), password } });
    else if (mode === 'owner') await api('POST /api/auth/admin/login', { body: { username: username.trim(), password } });
    else await api('POST /api/auth/agent/login', { body: { whatsapp: whatsapp.trim(), pin } });
    await refresh();
  });

  const canSubmit =
    mode === 'staff'
      ? email.trim() !== '' && password !== ''
      : mode === 'owner'
        ? username.trim() !== '' && password !== ''
        : whatsapp.trim() !== '' && pin.length === 4;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) void login.run();
  };
  const switchTo = (next: Mode) => {
    setMode(next);
    setPassword('');
    login.setError(null);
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
            <h1>{mode === 'owner' ? 'Owner sign-in' : 'Welcome back'}</h1>
            <span className="muted">
              {mode === 'owner' ? 'Break-glass access for the practice owner' : `Sign in to ${PRODUCT_NAME}`}
            </span>
          </div>
          {mode === 'staff' && (
            <>
              <Field label="Email" type="email" inputMode="email" value={email} onChange={setEmail} autoComplete="username" />
              <Field
                label="Password"
                type="password"
                value={password}
                onChange={setPassword}
                autoComplete="current-password"
                hint="Forgot it? Ask an admin to issue you a temporary password."
              />
            </>
          )}
          {mode === 'owner' && (
            <>
              <Field label="Username" value={username} onChange={setUsername} autoComplete="username" />
              <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
            </>
          )}
          {mode === 'pin' && (
            <>
              <PhoneField value={whatsapp} onChange={setWhatsapp} />
              <PinField value={pin} onChange={setPin} />
            </>
          )}
          {login.error && <Notice tone="error">{login.error}</Notice>}
          <button type="submit" className="btn btn--block" disabled={!canSubmit || login.busy}>
            <Lock size={16} aria-hidden />
            {login.busy ? 'Signing in…' : 'Sign in'}
          </button>
          <div className="login__alternatives">
            {mode !== 'staff' && (
              <button type="button" className="login__link" onClick={() => switchTo('staff')}>
                Sign in with email and password
              </button>
            )}
            {mode !== 'pin' && (
              <button type="button" className="login__link" onClick={() => switchTo('pin')}>
                Sign in with WhatsApp PIN
              </button>
            )}
            {mode !== 'owner' && (
              <button type="button" className="login__link" onClick={() => switchTo('owner')}>
                Owner sign-in
              </button>
            )}
          </div>
        </form>
      </Card>
    </main>
  );
}
