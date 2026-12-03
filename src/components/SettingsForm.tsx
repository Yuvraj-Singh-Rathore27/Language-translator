'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/client/api';
import { LanguageSelect } from './LanguageSelect';

export function SettingsForm({ user }: { user: { name: string; email: string; preferredLanguage: string } }) {
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [language, setLanguage] = useState(user.preferredLanguage);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      await api('/api/user/profile', { method: 'PATCH', body: { name, preferredLanguage: language } });
      setStatus({ kind: 'ok', text: 'Saved.' });
      router.refresh();
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function signOut() {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    router.replace('/login');
    router.refresh();
  }

  async function deleteAccount() {
    const password = window.prompt('This permanently deletes your account, your events and their transcripts. Enter your password to confirm.');
    if (!password) return;
    try {
      await api('/api/user', { method: 'DELETE', body: { password } });
      router.replace('/');
      router.refresh();
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    }
  }

  return (
    <form className="stack" onSubmit={save}>
      <div className="card stack">
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
        </label>
        <label className="field">
          Email
          <input value={user.email} disabled />
        </label>
        <label className="field">
          Default speaker language for new events
          <LanguageSelect value={language} onChange={setLanguage} />
        </label>
      </div>
      <div className="row">
        <button type="submit" className="btn btn-primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </button>
        {status ? (
          <span className={status.kind === 'error' ? 'error' : 'muted'} role="status">
            {status.text}
          </span>
        ) : null}
        <span className="spacer" />
        <button type="button" className="btn" onClick={signOut}>
          Sign out
        </button>
        <button type="button" className="btn btn-danger" onClick={deleteAccount}>
          Delete account
        </button>
      </div>
    </form>
  );
}
