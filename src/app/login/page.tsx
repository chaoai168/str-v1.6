'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { t } from '@/lib/i18n';
import type { UiLang } from '@/lib/types';

export default function LoginPage() {
  const router = useRouter();
  const [lang, setLang] = useState<UiLang>('en');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          password,
          deviceLabel: typeof navigator !== 'undefined' ? navigator.platform || 'browser' : 'web',
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error || 'Sign in failed');
        setBusy(false);
        return;
      }
      router.replace('/');
      router.refresh();
    } catch {
      setError('Connection error — check that the local Mac server is running.');
      setBusy(false);
    }
  }

  return (
    <main className="min-h-dvh flex items-center justify-center p-4" style={{ backgroundColor: 'var(--bg)' }}>
      <div className="apple-card w-full max-w-sm p-7 shadow-sm">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{t(lang, 'appName')}</h1>
            <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
              {t(lang, 'signInSubtitle')}
            </p>
          </div>
          <div className="flex rounded-lg p-0.5 border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--surface-2)' }}>
            {(['en', 'ja'] as const).map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setLang(code)}
                className="px-2.5 py-1 text-xs rounded-md font-medium cursor-pointer"
                style={{
                  backgroundColor: lang === code ? 'var(--surface)' : 'transparent',
                  color: lang === code ? 'var(--text)' : 'var(--text-secondary)',
                }}
              >
                {code === 'en' ? 'EN' : '日本語'}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="email" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {lang === 'ja' ? 'ユーザー名 / メール' : 'Username or Email'}
            </label>
            <input
              id="email"
              type="text"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="owner@str.local"
              className="apple-input w-full px-3 py-2.5 text-sm"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
              {t(lang, 'passwordLabel')}
            </label>
            <input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="apple-input w-full px-3 py-2.5 text-sm"
            />
          </div>

          {error && (
            <p className="text-xs font-medium" style={{ color: 'var(--danger)' }} role="alert">
              {error}
            </p>
          )}

          <button type="submit" disabled={busy} className="apple-btn apple-btn-primary w-full py-2.5 text-sm">
            {busy ? t(lang, 'signingIn') : t(lang, 'signInButton')}
          </button>
        </form>

        {process.env.NODE_ENV !== 'production' && (
          <div className="mt-6 pt-4 border-t text-xs space-y-1.5" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
            <div className="font-medium" style={{ color: 'var(--text)' }}>
              {lang === 'ja' ? 'ローカル開発アカウント (クイック入力)' : 'Local dev accounts (quick fill)'}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setEmail('owner@str.local');
                  setPassword('owner-local-dev');
                  setLang('en');
                }}
                className="apple-btn flex-1 text-xs"
              >
                Admin (All 14)
              </button>
              <button
                type="button"
                onClick={() => {
                  setEmail('sapporo@str.local');
                  setPassword('sapporo-local-dev');
                  setLang('ja');
                }}
                className="apple-btn flex-1 text-xs"
              >
                札幌担当 (JA)
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
