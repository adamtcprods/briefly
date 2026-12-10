'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { FileAudio, FileImage, FileText, FileVideo, MessageSquare } from 'lucide-react';
import {
  NOTEBOOK_SEARCH_QUERY_LIMIT, sourceSearchHref, sourceSearchLocation,
  type ConversationSearchHit, type NotebookSearchResults,
} from '@/lib/notebook-content-search';
import NotebookSearch from './notebook-search';

type SearchResponse = { query: string; revision: number } & ({ results: NotebookSearchResults } | { error: string });
const sourceIcons = { pdf: FileText, image: FileImage, audio: FileAudio, video: FileVideo };

export default function NotebookContentSearch({ notebookId, revision, onOpenPdf, onOpenConversation, canOpenConversation }: {
  notebookId: string;
  revision: number;
  onOpenPdf: (location: { documentId: string; filename: string; page: number }) => void;
  onOpenConversation: (hit: ConversationSearchHit) => void;
  canOpenConversation: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const resultsId = useId();
  const [value, setValue] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [retry, setRetry] = useState(0);
  const query = value.trim();
  const open = expanded && !!query;
  const current = open && response?.query === query && response.revision === revision ? response : null;
  const results = current && 'results' in current ? current.results : null;
  const count = results ? results.sources.length + results.conversations.length : 0;
  const error = current && 'error' in current ? current.error : null;
  const feedback = !open ? '' : error || (!results ? 'Searching…' : count ? `${count} ${count === 1 ? 'match' : 'matches'}` : 'No matches. Try a different search.');

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const fallback = 'Couldn’t search this notebook. Try again.';
      try {
        const res = await fetch(`/api/notebooks/${encodeURIComponent(notebookId)}/find`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }), signal: controller.signal,
        });
        if (!res.ok) {
          if (!controller.signal.aborted) setResponse({ query, revision, error: res.status === 401 ? 'Sign in again to search this notebook.' : fallback });
          return;
        }
        const results: NotebookSearchResults = await res.json();
        if (!controller.signal.aborted) setResponse({ query, revision, results });
      } catch {
        if (!controller.signal.aborted) setResponse({ query, revision, error: fallback });
      }
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [notebookId, open, query, retry, revision]);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setExpanded(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function closeAndFocus() {
    root.current?.querySelector('input')?.focus();
    setExpanded(false);
  }

  return <div className="notebook-content-search" ref={root}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false); }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape' && open) { event.stopPropagation(); closeAndFocus(); }
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); setExpanded(true); }
    }}>
    <NotebookSearch value={value} label="Search this notebook" landmark="This notebook"
      maxLength={NOTEBOOK_SEARCH_QUERY_LIMIT} controls={open ? resultsId : undefined}
      onChange={next => { if (next.trim() !== query) setResponse(null); setValue(next); setExpanded(true); }}
      onFocus={() => setExpanded(true)} onEscape={() => setExpanded(false)}/>
    <span className="sr-only" role="status">{feedback}</span>
    {open && <div id={resultsId} className="menu-popover notebook-search-results" role="region" aria-label="Notebook search results">
      {!count && <p className="search-result-feedback">{feedback}</p>}
      {error && <button type="button" className="panel-action button-small" onClick={() => { setResponse(null); setRetry(n => n + 1); }}>Retry search</button>}
      {!!results?.sources.length && <section className="search-result-group" aria-label="Matching sources">
        <h2>Sources</h2>
        <ul>{results.sources.map(hit => {
          const location = sourceSearchLocation(hit);
          const Icon = sourceIcons[hit.source_type];
          return <li key={`${hit.document_id}:${hit.page_number ?? ''}:${hit.source_kind}:${hit.start_ms ?? ''}`}>
            <a className="notebook-search-result" href={sourceSearchHref(hit)} target={hit.source_type === 'pdf' ? undefined : '_blank'}
              rel={hit.source_type === 'pdf' ? undefined : 'noopener noreferrer'} onClick={event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                closeAndFocus();
                if (hit.source_type !== 'pdf') return;
                event.preventDefault();
                onOpenPdf({ documentId: hit.document_id, filename: hit.filename, page: hit.page_number ?? 1 });
              }}>
              <Icon size={16} aria-hidden="true"/>
              <span className="search-result-body">
                <span className="search-result-title">{hit.filename}</span>
                {hit.source_type !== 'pdf' && <span className="sr-only"> (opens in a new tab)</span>}
                {location && <span className="search-result-location">{location}</span>}
                {hit.excerpt && <span className="search-result-excerpt">{hit.excerpt}</span>}
              </span>
            </a>
          </li>;
        })}</ul>
      </section>}
      {!!results?.conversations.length && <section className="search-result-group" aria-label="Matching conversations">
        <h2>Conversations</h2>
        {!canOpenConversation && <p className="search-result-feedback">Finish your current reply or edit to open a match.</p>}
        <ul>{results.conversations.map(hit => <li key={hit.conversation_id}>
          <button type="button" className="notebook-search-result" disabled={!canOpenConversation} onClick={() => { closeAndFocus(); onOpenConversation(hit); }}>
            <MessageSquare size={16} aria-hidden="true"/>
            <span className="search-result-body">
              <span className="search-result-title">{hit.title}</span>
              {hit.excerpt && <span className="search-result-excerpt">{hit.excerpt}</span>}
            </span>
          </button>
        </li>)}</ul>
      </section>}
    </div>}
  </div>;
}
