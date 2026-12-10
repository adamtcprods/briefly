'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { BookMarked, ChevronDown, LayoutGrid } from 'lucide-react';
import { filterNotebooks, type NotebookSummary } from '@/lib/notebooks';
import NotebookSearch from './notebook-search';

type Collection =
  | { status: 'idle' | 'loading' | 'error' }
  | { status: 'ready'; notebooks: NotebookSummary[] };

export default function NotebookSwitcher({ currentId, currentTitle }: { currentId: string | null; currentTitle?: string }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [collection, setCollection] = useState<Collection>({ status: 'idle' });
  const [query, setQuery] = useState('');
  const notebooks = collection.status === 'ready' ? collection.notebooks : [];
  const matches = filterNotebooks(notebooks, query);

  async function loadNotebooks() {
    if (collection.status === 'loading') return;
    setCollection({ status: 'loading' });
    try {
      const response = await fetch('/api/notebooks');
      if (!response.ok) throw new Error();
      setCollection({ status: 'ready', notebooks: await response.json() });
    } catch {
      setCollection({ status: 'error' });
    }
  }

  function closeMenu(restoreFocus = false) {
    menu.current?.removeAttribute('open');
    if (restoreFocus) menu.current?.querySelector('summary')?.focus();
  }

  return <details ref={menu} className="header-menu" onToggle={event => {
    if (event.currentTarget.open) void loadNotebooks();
  }}>
    <summary className="menu-trigger notebook-trigger" aria-label={currentTitle ? `Choose notebook (current: ${currentTitle})` : 'Choose notebook'}>
      <BookMarked size={19} aria-hidden="true"/>
      <span>{currentTitle || 'Notebooks'}</span>
      <ChevronDown size={15} aria-hidden="true"/>
    </summary>
    <nav className="menu-popover notebook-popover" aria-label="Notebooks">
      <NotebookSearch value={query} onChange={setQuery}/>
      <div className="notebook-list">
        {collection.status === 'error' ? <>
          <p className="menu-empty" role="status">Could not load notebooks.</p>
          <button type="button" className="menu-action" onClick={() => void loadNotebooks()}>Try again</button>
        </> : collection.status !== 'ready' ? <p className="menu-empty" role="status">Loading notebooks…</p>
          : matches.length ? matches.map(book => <Link key={book.id} className="notebook-link" href={`/notebooks/${book.id}`}
            aria-current={book.id === currentId ? 'page' : undefined} onNavigate={() => closeMenu(book.id === currentId)}>
            <BookMarked size={16} aria-hidden="true"/><span>{book.title}</span>
          </Link>) : <p className="menu-empty" role="status">{notebooks.length ? 'No matching notebooks' : 'No notebooks yet'}</p>}
      </div>
      <Link className="notebook-link notebook-library-link" href="/" onNavigate={() => closeMenu()}><LayoutGrid size={16} aria-hidden="true"/> All notebooks</Link>
    </nav>
  </details>;
}
