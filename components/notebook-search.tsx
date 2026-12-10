'use client';

import { useRef } from 'react';
import { Search, X } from 'lucide-react';

export default function NotebookSearch({ value, onChange, label = 'Search notebooks', landmark = 'Notebooks', controls, maxLength, onFocus, onEscape }: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  landmark?: string;
  controls?: string;
  maxLength?: number;
  onFocus?: () => void;
  onEscape?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);

  function clear() {
    input.current?.focus();
    onChange('');
  }

  return <div className="notebook-search" role="search" aria-label={landmark}>
    <Search className="notebook-search-icon" size={17} aria-hidden="true"/>
    <input ref={input} type="search" aria-label={label} placeholder={`${label}…`} autoComplete="off" aria-controls={controls}
      maxLength={maxLength} value={value} onChange={event => onChange(event.target.value)} onFocus={onFocus} onKeyDown={event => {
        if (event.key === 'Escape' && (value || onEscape) && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          if (onEscape) onEscape();
          else clear();
        }
      }}/>
    {value && <button type="button" className="icon-button notebook-search-clear" onClick={clear} aria-label="Clear search"><X size={16} aria-hidden="true"/></button>}
  </div>;
}
