'use client';
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

const fields = {
  notebook: { heading: 'Rename Notebook', label: 'Notebook Title', save: 'Save title', maxLength: 120 },
  source: { heading: 'Rename Source', label: 'Source Name', save: 'Save name', maxLength: 255 },
  conversation: { heading: 'Rename Conversation', label: 'Conversation Title', save: 'Save title', maxLength: 120 },
};

export default function NameDialog({ kind = 'notebook', current, onSave, onClose }: {
  kind?: keyof typeof fields; current: string | null; onSave: (name: string) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(current ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { heading, label, save, maxLength } = fields[kind];
  const creating = current === null;
  const name = draft.trim();
  const canSave = !busy && !!name && name !== current && name.length <= maxLength;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.select();
    return () => element.close();
  }, []);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} className="name-dialog" aria-labelledby="name-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header>
      <h2 id="name-dialog-title">{creating ? 'New Notebook' : heading}</h2>
      <button type="button" className="icon-button" aria-label="Close" disabled={busy} onClick={close}><X size={18} aria-hidden="true"/></button>
    </header>
    <form onSubmit={async event => {
      event.preventDefault();
      if (!canSave) return;
      setBusy(true);
      setError('');
      try { await onSave(name); close(); }
      catch (error) {
        setError(error instanceof Error ? error.message : 'Could not save changes. Try again.');
        setBusy(false);
      }
    }}>
      <label>{label}<input ref={input} autoFocus required maxLength={maxLength} value={draft} readOnly={busy}
        onChange={event => setDraft(event.target.value)} placeholder={creating ? 'Untitled notebook' : undefined}/></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" className="primary" disabled={!canSave}>{busy ? 'Saving…' : creating ? 'Create notebook' : save}</button>
    </form>
  </dialog>;
}
