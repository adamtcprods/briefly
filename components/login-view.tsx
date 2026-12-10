'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { Brand } from '@/components/brand';
import ThemeToggle from '@/components/theme-toggle';

export function LoginView({ initialSignup = false }: { initialSignup?: boolean }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [signup, setSignup] = useState(initialSignup);
  const router = useRouter();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, action: signup ? 'signup' : 'signin' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (data.confirmation) {
        setSignup(false);
        setNotice('Check your email to confirm your account, then sign in.');
      } else {
        router.push('/');
        router.refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Sign in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-shell">
      <header className="site-header">
        <Link href="/" aria-label="Briefly home"><Brand/></Link>
        <ThemeToggle/>
      </header>
      <main className="login-layout">
        <section className="login-card" aria-labelledby="auth-title">
          <h2 id="auth-title">{signup ? 'Create an account' : 'Welcome back'}</h2>
          <p className="muted">{signup ? 'Start a notebook for your research.' : 'Sign in to your workspace.'}</p>
          <form onSubmit={submit}>
            <label>
              Email address
              <input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com"/>
            </label>
            <label>
              Password
              <input type="password" autoComplete={signup ? 'new-password' : 'current-password'} required minLength={6} value={password} onChange={e => setPassword(e.target.value)} placeholder={signup ? 'At least 6 characters' : 'Enter your password'}/>
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            {notice && <p className="notice" role="status">{notice}</p>}
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
              <ArrowRight size={16}/>
            </button>
          </form>
          <div className="auth-switch">
            {signup ? 'Already have an account?' : 'New to Briefly?'}{' '}
            <button type="button" disabled={busy} onClick={() => { setSignup(!signup); setError(''); setNotice(''); }}>
              {signup ? 'Sign in' : 'Create an account'}
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}

export default function LoginWithSearchParams() {
  const searchParams = useSearchParams();
  const initialSignup = searchParams.get('mode') === 'signup';
  return <LoginView key={initialSignup ? 'signup' : 'signin'} initialSignup={initialSignup}/>;
}
