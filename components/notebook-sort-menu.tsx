'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowDownUp, Check } from 'lucide-react';
import type { NotebookSort } from '@/lib/notebooks';

const options: { value: NotebookSort; label: string }[] = [
  { value: 'title', label: 'Title' },
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
];

export default function NotebookSortMenu({ value, onChange }: { value: NotebookSort; onChange: (value: NotebookSort) => void }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const selected = options.find(option => option.value === value)!;

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    function closeOutside(event: Event) {
      if (!container.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return <div ref={container} className="notebook-sort">
    <button ref={trigger} type="button" className="notebook-sort-trigger" aria-label={`Sort notebooks, ${selected.label} selected`}
      aria-haspopup="menu" aria-expanded={open} title="Sort notebooks" onClick={() => setOpen(!open)}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          setOpen(true);
        }
      }}>
      <ArrowDownUp size={18} aria-hidden="true"/>
    </button>
    {open && <div ref={menu} className="menu-popover notebook-sort-popover" role="menu" aria-label="Sort notebooks" onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []);
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      let next = index;
      if (event.key === 'ArrowDown') next = (index + 1) % items.length;
      else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = items.length - 1;
      else return;
      event.preventDefault();
      items[next]?.focus();
    }}>
      {options.map(option => <button key={option.value} type="button" className="menu-action notebook-sort-option"
        role="menuitemradio" aria-checked={value === option.value} onClick={() => { onChange(option.value); close(); }}>
        <span>{option.label}</span>{value === option.value && <Check size={16} aria-hidden="true"/>}
      </button>)}
    </div>}
  </div>;
}
