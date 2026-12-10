'use client';

import { useEffect, useId, useRef, useState } from 'react';

const copy = {
  notebook: { heading: 'Delete Notebook?', scope: 'all its sources and conversations.', label: 'Delete notebook' },
  conversation: { heading: 'Delete Conversation?', scope: 'all its messages.', label: 'Delete conversation' },
  document: { heading: 'Delete Source?', scope: 'its extracted pages and search index.', label: 'Delete source' },
} as const;

export default function DeleteDialog({ kind, title, onDelete, onClose }: {
  kind: keyof typeof copy; title: string; onDelete: () => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId(), description = useId();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const labels = copy[kind];

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} className="name-dialog delete-dialog" aria-labelledby={heading} aria-describedby={description} onCancel={event => {
    event.preventDefault();
    if (!deleting) close();
  }}>
    <h2 id={heading}>{labels.heading}</h2>
    <p id={description}>This permanently deletes “{title}” and {labels.scope}</p>
    <form onSubmit={async event => {
      event.preventDefault();
      if (deleting) return;
      setDeleting(true);
      setError('');
      try {
        await onDelete();
        close();
      } catch (error) {
        setError(error instanceof Error ? error.message : `Could not delete the ${kind}. Try again.`);
        setDeleting(false);
      }
    }}>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="delete-dialog-actions">
        <button type="button" className="outline" autoFocus disabled={deleting} onClick={close}>Cancel</button>
        <button type="submit" className="primary delete-confirm" disabled={deleting}>{deleting ? 'Deleting…' : labels.label}</button>
      </div>
    </form>
  </dialog>;
}
