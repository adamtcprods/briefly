import { Check, Copy, Pencil, RotateCw } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { QUESTION_LIMIT, type ChatMessage } from '@/lib/chat';
import type { Source } from '@/lib/citations';
import ChatAnswer from './chat-answer';

export function QuestionEditor({ value, onSave, onCancel }: { value: string; onSave: (text: string) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(value);
  const text = draft.trim();
  return <form className="question-editor" onSubmit={event => { event.preventDefault(); if (text && text !== value) onSave(text); }}
    onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) onCancel(); }}>
    <textarea aria-label="Edit question" rows={3} maxLength={QUESTION_LIMIT} value={draft} autoFocus onChange={event => setDraft(event.target.value)}/>
    <div className="message-actions">
      <button type="button" className="outline button-small" onClick={onCancel}>Cancel</button>
      <button type="submit" className="primary button-small" disabled={!text || text === value}>Save &amp; resend</button>
    </div>
  </form>;
}

export function MessageEditButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className="icon-button edit-question-button" aria-label="Edit question" title="Edit question" onClick={onClick}><Pencil size={16} aria-hidden="true"/></button>;
}

export function MessageRetryButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className="icon-button" aria-label="Retry answer" title="Retry answer" onClick={onClick}><RotateCw size={16} aria-hidden="true"/></button>;
}

export function MessageCopyButton({ label, getText }: { label: string; getText: () => string }) {
  const [feedback, setFeedback] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const copied = feedback === 'copied';
  const failed = feedback === 'failed';

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setFeedback('idle'), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    if (feedback === 'copying') return;
    setFeedback('copying');
    try {
      await navigator.clipboard.writeText(getText());
      setFeedback('copied');
    } catch {
      setFeedback('failed');
    }
  }

  return <>
    <button type="button" className="icon-button" aria-label={label} title={copied ? 'Copied' : label} onClick={() => void copy()}>
      {copied ? <Check size={16} aria-hidden="true"/> : <Copy size={16} aria-hidden="true"/>}
    </button>
    <span role="status" className={failed ? 'copy-feedback muted' : 'sr-only'}>
      {failed ? 'Couldn’t copy. Select the message text and copy it manually.' : copied ? 'Copied' : ''}
    </span>
  </>;
}

export const ResponseMessage = memo(function ResponseMessage({ message, thinking, streaming, sourceNames, onRetry, onCitation }: {
  message: ChatMessage; thinking: boolean; streaming: boolean; sourceNames?: ReadonlyMap<string, string>;
  onRetry?: () => void; onCitation: (source: Source) => void;
}) {
  const answer = useRef<HTMLDivElement>(null);

  return <div className="message assistant" id={`chat-message-${message.id}`} tabIndex={-1}>
    <span className="sr-only">Briefly</span>
    {thinking ? <span className="muted" role="status">Thinking…</span> : <div ref={answer}><ChatAnswer content={message.content} citations={message.citations} sourceNames={sourceNames} onCitation={onCitation}/></div>}
    {!streaming && <div className="message-actions">
      <MessageCopyButton label="Copy response" getText={() => answer.current?.innerText ?? message.content}/>
      {onRetry && <MessageRetryButton onClick={onRetry}/>}
    </div>}
  </div>;
});
