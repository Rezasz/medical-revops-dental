import { useState, type FormEvent } from 'react';
import { useSession } from '../../app/session';
import { api } from '../../lib/api';
import { Button, Card, Field, Notice, Segmented, useAction } from '../../ui';
import './login.css';

type Tab = 'admin' | 'agent';

export function LoginPage() {
  const { refresh } = useSession();
  const [tab, setTab] = useState<Tab>('admin');
  const [logoFailed, setLogoFailed] = useState(false);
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
      {logoFailed ? (
        <h1 className="login__wordmark">PRIMA LUXURY</h1>
      ) : (
        <img className="login__logo" src="/logo.png" alt="Prima Luxury" onError={() => setLogoFailed(true)} />
      )}
      <Card className="login__card">
        <form className="stack" onSubmit={submit}>
          <Segmented
            label="Sign in as"
            value={tab}
            onChange={(t) => {
              setTab(t);
              login.setError(null);
            }}
            options={[
              { value: 'admin', label: 'Admin' },
              { value: 'agent', label: 'Agent' },
            ]}
          />
          {tab === 'admin' ? (
            <>
              <Field label="Username" value={username} onChange={setUsername} autoComplete="username" />
              <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
            </>
          ) : (
            <>
              <Field label="WhatsApp number" type="tel" inputMode="tel" placeholder="+9715…" value={whatsapp} onChange={setWhatsapp} autoComplete="tel" />
              <Field
                label="PIN"
                type="password"
                inputMode="numeric"
                maxLength={4}
                value={pin}
                onChange={(v) => setPin(v.replace(/\D/g, ''))}
                autoComplete="one-time-code"
                hint="Your PIN comes by WhatsApp from the Prima number. Ask the admin for a new one."
              />
            </>
          )}
          {login.error && <Notice tone="error">{login.error}</Notice>}
          <button type="submit" className="btn btn--block" disabled={!canSubmit || login.busy}>
            {login.busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </Card>
    </main>
  );
}
