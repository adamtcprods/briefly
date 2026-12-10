'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { BookMarked, EllipsisVertical, Pencil, Trash2 } from 'lucide-react';
import type { NotebookSummary } from '@/lib/notebooks';

export type DashboardNotebook = NotebookSummary & { sourceCount: number };
export type NotebookLayout = 'grid' | 'list';

type CollectionProps = {
  notebooks: DashboardNotebook[];
  layout: NotebookLayout;
  onEdit: (notebook: DashboardNotebook) => void;
  onDelete: (notebook: DashboardNotebook) => void;
};

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const sourceLabel = (count: number) => count === 1 ? 'source' : 'sources';

function NotebookIcon({ size }: { size: number }) {
  return <BookMarked className="notebook-icon" size={size} strokeWidth={1.65} aria-hidden="true"/>;
}

function CreatedDate({ date }: { date: string }) {
  return <time dateTime={date}>{dateFormat.format(new Date(date))}</time>;
}

function NotebookMetadata({ notebook, className }: { notebook: DashboardNotebook; className?: string }) {
  return <span className={className ? `notebook-card-meta ${className}` : 'notebook-card-meta'}>
    <CreatedDate date={notebook.created_at}/><span aria-hidden="true">·</span>
    <span>{notebook.sourceCount} {sourceLabel(notebook.sourceCount)}</span>
  </span>;
}

function NotebookActions({ notebook, onEdit, onDelete }: Pick<CollectionProps, 'onEdit' | 'onDelete'> & { notebook: DashboardNotebook }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);

  function close(restoreFocus = false) {
    menu.current?.removeAttribute('open');
    if (restoreFocus) trigger.current?.focus();
  }

  return <details ref={menu} name="dashboard-notebook-actions" className="notebook-action-menu" onKeyDown={event => {
    if (event.key === 'Escape' && event.currentTarget.open) {
      event.stopPropagation();
      close(true);
    }
  }}>
    <summary ref={trigger} className="menu-trigger" aria-label={`Actions for ${notebook.title}`}>
      <EllipsisVertical size={20} aria-hidden="true"/>
    </summary>
    <div className="menu-popover notebook-actions-popover">
      <button type="button" className="menu-action" onClick={() => { close(true); onEdit(notebook); }}>
        <Pencil size={16} aria-hidden="true"/> Edit title
      </button>
      <button type="button" className="menu-action notebook-delete-action" onClick={() => { close(true); onDelete(notebook); }}>
        <Trash2 size={16} aria-hidden="true"/> Delete
      </button>
    </div>
  </details>;
}

export default function NotebookCollection({ notebooks, layout, onEdit, onDelete }: CollectionProps) {
  const collection = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function closeOutside(event: Event) {
      const openMenu = collection.current?.querySelector('details[open]');
      if (openMenu && !openMenu.contains(event.target as Node)) openMenu.removeAttribute('open');
    }
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, []);

  return <div ref={collection} className="notebook-collection" data-layout={layout}>
    {layout === 'grid' ? <ul className="notebook-grid" role="list" aria-label="Notebooks">
      {notebooks.map(notebook => <li className="notebook-tile" key={notebook.id}>
        <Link className="notebook-card-link" href={`/notebooks/${notebook.id}`}>
          <NotebookIcon size={34}/>
          <span className="notebook-entry-title">{notebook.title}</span>
          <NotebookMetadata notebook={notebook}/>
        </Link>
        <NotebookActions notebook={notebook} onEdit={onEdit} onDelete={onDelete}/>
      </li>)}
    </ul> : <table className="notebook-table" aria-label="Notebooks">
      <colgroup><col/><col className="notebook-sources-col"/><col className="notebook-created-col"/><col className="notebook-actions-col"/></colgroup>
      <thead><tr>
        <th scope="col">Title</th><th scope="col" className="notebook-table-meta">Sources</th>
        <th scope="col" className="notebook-table-meta">Created</th><th scope="col"><span className="sr-only">Actions</span></th>
      </tr></thead>
      <tbody>{notebooks.map(notebook => <tr key={notebook.id}>
        <th scope="row">
          <Link className="notebook-row-link" href={`/notebooks/${notebook.id}`}>
            <NotebookIcon size={17}/>
            <span className="notebook-row-heading">
              <span className="notebook-entry-title">{notebook.title}</span>
              <NotebookMetadata notebook={notebook} className="notebook-mobile-meta"/>
            </span>
          </Link>
        </th>
        <td className="notebook-table-meta">{notebook.sourceCount} {sourceLabel(notebook.sourceCount)}</td>
        <td className="notebook-table-meta"><CreatedDate date={notebook.created_at}/></td>
        <td className="notebook-action-cell"><NotebookActions notebook={notebook} onEdit={onEdit} onDelete={onDelete}/></td>
      </tr>)}</tbody>
    </table>}
  </div>;
}
