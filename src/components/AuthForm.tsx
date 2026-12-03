'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, safeNext } from '@/client/api';
import { LanguageSelect } from './LanguageSelect';

export function AuthForm({ mode, next }: { mode: 'login' | 'register'; next?: string }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [language, setLanguage] = useState('en');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const register = mode === 'register';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (register) {
        await api('/api/auth/register', {
          body: { name, email, password, preferredLanguage: language },
        });
      } else {
        await api('/api/auth/login', { body: { email, password } });
      }
      router.replace(safeNext(next));
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const switchHref = `${register ? '/login' : '/register'}${next ? `?next=${encodeURIComponent(next)}` : ''}`;

  return (
    <div className="narrow card">
      <h1>{register ? 'Create your account' : 'Sign in'}</h1>
      <p className="muted">{register ? 'For event organizers. Listeners don’t need an account.' : 'Welcome back.'}</p>
      <form className="stack" onSubmit={submit}>
        {register ? (
          <label className="field">
            Your name
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={80} />
          </label>
        ) : null}
        <label className="field">
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
        </label>
        <label className="field">
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={register ? 'new-password' : 'current-password'}
            minLength={register ? 8 : undefined}
            required
          />
        </label>
        {register ? (
          <>
            <label className="field">
              Usual speaker language (you can change it per event)
              <LanguageSelect value={language} onChange={setLanguage} />
            </label>
          </>
        ) : null}
        {error ? <p className="error" role="alert">{error}</p> : null}
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}
        </button>
      </form>
      <p className="muted small" style={{ marginTop: 14, marginBottom: 0 }}>
        {register ? 'Already have an account?' : 'New here?'} <Link href={switchHref}>{register ? 'Sign in' : 'Create an account'}</Link>
      </p>
    </div>
  );
}
