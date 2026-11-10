import { Lock } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { PRACTICE_NAME, PRODUCT_NAME } from '../../app/brand';
import { BrandMark } from '../../app/BrandMark';
import { useSession } from '../../app/session';
import { api } from '../../lib/api';
import { Button, Card, Field, Notice, Segmented, useAction } from '../../ui';
import './login.css';

type Tab = 'admin' | 'agent';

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
  const [tab, setTab] = useState<Tab>('admin');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [pin, setPin] = useState('');

  const login = useAction(async () => {
    if (tab === 'admin') await api('POST /api/auth/admin/login', { body: { username: username.trim(), password } });
    else await api('POST /api/auth/agent/login', { body: { whatsapp: whatsapp.trim(), pin } });
    await refresh();
  });

  const canSubmit = tab === 'admin' ? username.trim() !== '' && password !== '' : whatsapp.trim() !== '' && pin.length === 4;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) void login.run();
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
            <h1>Welcome back</h1>
            <span className="muted">Sign in to {PRODUCT_NAME}</span>
          </div>
          <Segmented
            label="Sign in as"
            value={tab}
            onChange={(t) => {
              setTab(t);
              login.setError(null);
            }}
            options={[
              { value: 'agent', label: 'Agent' },
              { value: 'admin', label: 'Admin' },
            ]}
          />
          {tab === 'admin' ? (
            <>
              <Field label="Username" value={username} onChange={setUsername} autoComplete="username" />
              <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
            </>
          ) : (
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
        </form>
      </Card>
    </main>
  );
}
