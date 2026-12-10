'use client';
import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { X } from 'lucide-react';

export default function Viewer({ documentId, filename, initialPage, onClose }: { documentId: string; filename: string; initialPage: number; onClose: () => void }) {
  const [nav, setNav] = useState<{ base: number; page: number } | null>(null);
  const page = nav?.base === initialPage ? nav.page : initialPage;
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | undefined;
    async function load() {
      setPdf(null);
      setCount(0);
      setError('');
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
        const loading = pdfjs.getDocument({ url: `/api/documents/${encodeURIComponent(documentId)}/file`, wasmUrl: '/pdfjs/wasm/' });
        task = loading;
        const doc = await loading.promise;
        if (cancelled) { void loading.destroy(); return; }
        setPdf(doc);
        setCount(doc.numPages);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not open PDF');
      }
    }
    void load();
    return () => { cancelled = true; void task?.destroy(); };
  }, [documentId]);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | undefined;
    async function render() {
      try {
        const pdfPage = await pdf!.getPage(Math.min(Math.max(page, 1), pdf!.numPages));
        if (cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssViewport = pdfPage.getViewport({ scale: 1.4 });
        const renderViewport = pdfPage.getViewport({ scale: 1.4 * dpr });
        const el = canvas.current;
        if (!el || cancelled) return;
        el.width = Math.floor(renderViewport.width);
        el.height = Math.floor(renderViewport.height);
        el.style.width = `${Math.floor(cssViewport.width)}px`;
        el.style.height = `${Math.floor(cssViewport.height)}px`;
        renderTask = pdfPage.render({ canvas: el, viewport: renderViewport });
        await renderTask.promise;
      } catch (e) {
        if (!cancelled && !(e instanceof Error && e.name === 'RenderingCancelledException')) {
          setError(e instanceof Error ? e.message : 'Could not render page');
        }
      }
    }
    void render();
    return () => { cancelled = true; renderTask?.cancel(); };
  }, [pdf, page]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} className="viewer" onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === dialog.current) close(); }} aria-label="Document viewer">
    <div className="viewer-layout">
      <header className="viewer-head">
        <strong>{filename}</strong>
        <div className="viewer-controls">
          <button type="button" className="outline button-small" onClick={() => setNav({ base: initialPage, page: Math.max(1, page - 1) })} disabled={page <= 1}>Previous</button>
          <span>{page} / {count || '…'}</span>
          <button type="button" className="outline button-small" onClick={() => setNav({ base: initialPage, page: Math.min(count, page + 1) })} disabled={!count || page >= count}>Next</button>
          <button type="button" className="icon-button" aria-label="Close viewer" onClick={close}><X size={18} aria-hidden="true"/></button>
        </div>
      </header>
      <div className="viewer-body">
        {error && <p className="error">{error}</p>}
        <canvas ref={canvas} aria-label={`Page ${page} of ${filename}`}/>
      </div>
    </div>
  </dialog>;
}
