'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { LogOut, UserRound } from 'lucide-react';
import ThemeToggle from './theme-toggle';

export default function WorkspaceHeader({ email, navigation, search, actions }: {
  email: string;
  navigation: ReactNode;
  search?: ReactNode;
  actions?: ReactNode;
}) {
  const router = useRouter();
  const header = useRef<HTMLElement>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    function closeMenus(event: PointerEvent) {
      header.current?.querySelectorAll('details[open]').forEach(menu => {
        if (!menu.contains(event.target as Node)) menu.removeAttribute('open');
      });
    }
    document.addEventListener('pointerdown', closeMenus);
    return () => document.removeEventListener('pointerdown', closeMenus);
  }, []);

  async function signOut() {
    setSigningOut(true);
    setError('');
    try {
      const response = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'signout' }),
      });
      if (!response.ok) throw new Error();
      router.replace('/login');
      router.refresh();
    } catch {
      setError('Could not sign out. Try again.');
      setSigningOut(false);
    }
  }

  return <header ref={header} className={`workspace-header${search ? ' search-header' : ''}`} onKeyDown={event => {
    if (event.key !== 'Escape') return;
    const menu = header.current?.querySelector('details[open]');
    if (menu?.contains(event.target as Node)) {
      menu.removeAttribute('open');
      menu.querySelector('summary')?.focus();
    }
  }}>
    <div className="header-inner">
      <div className="header-navigation">{navigation}</div>
      {search && <div className="header-search">{search}</div>}
      <div className="header-actions">
        {actions}
        <ThemeToggle/>
        <details className="header-menu account-menu">
          <summary className="menu-trigger account-trigger" aria-label="Account" title="Account"><UserRound size={19} aria-hidden="true"/></summary>
          <div className="menu-popover account-popover">
            <p className="account-email">{email}</p>
            <button type="button" className="menu-action" disabled={signingOut} onClick={signOut}><LogOut size={16} aria-hidden="true"/> {signingOut ? 'Signing out…' : 'Sign out'}</button>
            {error && <p className="error" role="alert">{error}</p>}
          </div>
        </details>
      </div>
    </div>
  </header>;
}
