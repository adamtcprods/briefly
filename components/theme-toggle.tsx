'use client';
import { Moon, Sun } from 'lucide-react';

export default function ThemeToggle() {
  function toggle() {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = dark ? 'light' : 'dark';
    root.dataset.theme = theme;
    try { localStorage.setItem('briefly-theme', theme); } catch { /* Storage may be disabled. */ }
  }
  return <button type="button" className="theme-toggle" onClick={toggle} aria-label="Toggle color theme" title="Toggle color theme">
    <span className="when-light"><Moon size={17}/></span>
    <span className="when-dark"><Sun size={17}/></span>
  </button>;
}
