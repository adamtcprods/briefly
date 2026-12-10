'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LayoutGrid, List, Plus, Search } from 'lucide-react';
import { createNotebook, deleteNotebook, filterNotebooks, renameNotebook, sortNotebooks, type NotebookSort } from '@/lib/notebooks';
import { Brand, NotebookPlate } from './brand';
import DeleteDialog from './delete-dialog';
import NotebookCollection, { type DashboardNotebook, type NotebookLayout } from './notebook-collection';
import NameDialog from './name-dialog';
import NotebookSearch from './notebook-search';
import NotebookSortMenu from './notebook-sort-menu';
import WorkspaceHeader from './workspace-header';

type NotebookDialog = { kind: 'create' } | { kind: 'edit' | 'delete'; notebook: DashboardNotebook };
const layoutKey = 'briefly-notebook-layout';

export default function NotebookDashboard({ notebooks, email }: { notebooks: DashboardNotebook[] | null; email: string }) {
  const router = useRouter();
  const [dialog, setDialog] = useState<NotebookDialog | null>(null);
  const [query, setQuery] = useState('');
  const [layout, setLayout] = useState<NotebookLayout>('grid');
  const [sort, setSort] = useState<NotebookSort>('newest');
  const [retrying, startRetry] = useTransition();

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Read the saved preference after hydration so the server and initial client render agree.
      if (localStorage.getItem(layoutKey) === 'list') setLayout('list');
    } catch { /* Use the default when storage is unavailable. */ }
  }, []);

  function chooseLayout(next: NotebookLayout) {
    setLayout(next);
    try { localStorage.setItem(layoutKey, next); } catch { /* The choice still applies for this visit. */ }
  }

  async function saveName(title: string) {
    if (dialog?.kind === 'edit') {
      await renameNotebook(dialog.notebook.id, title);
      router.refresh();
    } else {
      const notebook = await createNotebook(title);
      router.push(`/notebooks/${notebook.id}`);
      router.refresh();
    }
  }

  const visible = sortNotebooks(filterNotebooks(notebooks ?? [], query), sort);
  const filtering = Boolean(query.trim());

  return <>
    <WorkspaceHeader email={email}
      navigation={<Link href="/" aria-label="Briefly home"><Brand/></Link>}
      search={<NotebookSearch value={query} onChange={setQuery}/>}
      actions={notebooks !== null && <div className="layout-toggle" role="group" aria-label="Notebook layout">
        <button type="button" aria-label="Grid view" title="Grid view" aria-pressed={layout === 'grid'} onClick={() => chooseLayout('grid')}><LayoutGrid size={17} aria-hidden="true"/></button>
        <button type="button" aria-label="List view" title="List view" aria-pressed={layout === 'list'} onClick={() => chooseLayout('list')}><List size={18} aria-hidden="true"/></button>
      </div>}/>
    <main className="dashboard">
      <div className="dashboard-title">
        <div className="dashboard-heading">
          <h1>Notebooks</h1>
          {notebooks !== null && <NotebookSortMenu value={sort} onChange={setSort}/>}
        </div>
        <button type="button" className="primary" onClick={() => setDialog({ kind: 'create' })}><Plus size={17} aria-hidden="true"/> Create notebook</button>
      </div>
      {notebooks === null ? <div className="dashboard-empty" role="status">
        <h2>Could not load notebooks</h2>
        <p>Try again to reload your library.</p>
        <button type="button" className="outline" disabled={retrying} onClick={() => startRetry(() => router.refresh())}>{retrying ? 'Retrying…' : 'Try again'}</button>
      </div> : (
        <>
          {filtering && <p className="sr-only" role="status">{visible.length} of {notebooks.length} notebooks</p>}
          {!notebooks.length ? <div className="dashboard-empty">
            <NotebookPlate/>
            <h2>No notebooks yet</h2>
            <p>Create a notebook to keep your PDFs and questions together.</p>
          </div> : !visible.length ? <div className="dashboard-empty">
            <Search size={26} aria-hidden="true"/>
            <h2>No matching notebooks</h2>
            <p>Try another name or clear the search.</p>
          </div> : <NotebookCollection notebooks={visible} layout={layout}
            onEdit={notebook => setDialog({ kind: 'edit', notebook })}
            onDelete={notebook => setDialog({ kind: 'delete', notebook })}/>}
        </>
      )}
    </main>
    {dialog?.kind === 'delete' ? <DeleteDialog kind="notebook" title={dialog.notebook.title} onDelete={async () => {
      await deleteNotebook(dialog.notebook.id);
      router.refresh();
    }} onClose={() => setDialog(null)}/> : dialog && <NameDialog current={dialog.kind === 'edit' ? dialog.notebook.title : null}
      onSave={saveName} onClose={() => setDialog(null)}/>}
  </>;
}
