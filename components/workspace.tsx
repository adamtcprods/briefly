'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowUp, BookOpen, ChevronDown, Clock3, FileAudio, FileImage, FileText, FileVideo, LoaderCircle, MessageSquare, Pencil, Plus, RotateCw, Square, SquarePen, Trash2, Upload, X } from 'lucide-react';
import { latestTurn, QUESTION_LIMIT, type Conversation } from '@/lib/chat';
import type { ConversationSearchHit } from '@/lib/notebook-content-search';
import { createNotebook, deleteNotebook, renameNotebook } from '@/lib/notebooks';
import type { NotebookDetail, NotebookDocument } from '@/lib/supabase';
import { NotebookPlate } from './brand';
import { MessageCopyButton, MessageEditButton, MessageRetryButton, QuestionEditor, ResponseMessage } from './chat-message';
import DeleteDialog from './delete-dialog';
import NameDialog from './name-dialog';
import NotebookOverview from './notebook-overview';
import NotebookContentSearch from './notebook-content-search';
import NotebookSwitcher from './notebook-switcher';
import { useNotebookChat } from './use-notebook-chat';
import Viewer from './viewer';
import WorkspaceHeader from './workspace-header';

type Doc = NotebookDocument;
type Detail = NotebookDetail;
type PdfLocation = {documentId:string;filename:string;page:number};
type NameTarget = { kind: 'create' } | { kind: 'notebook' | 'source' | 'conversation'; id: string; name: string };
type DeleteTarget =
  | { kind: 'notebook'; id: string; title: string }
  | { kind: 'conversation'; id: string; title: string }
  | { kind: 'document'; id: string; title: string };

function readySnapshotKey(documents: Doc[]) {
  return documents.filter(d => d.status === 'ready' || d.embedding_status === 'ready')
    .map(d => `${d.id}:${d.status}:${d.embedding_status ?? ''}`).join(',');
}

function hasPendingWork(detail: Detail | null, embeddingsEnabled: boolean) {
  if (!detail) return true;
  if (detail.overview.pending > 0) return true;
  return detail.documents.some(doc =>
    ['queued', 'processing'].includes(doc.status) ||
    ['queued', 'processing'].includes(doc.summary_status) ||
    (embeddingsEnabled && ['pending', 'queued', 'processing'].includes(doc.embedding_status ?? 'pending'))
  );
}
const PDF_ACCEPT = 'application/pdf,.pdf';
const MEDIA_ACCEPT = 'image/jpeg,.jpg,.jpeg,image/png,.png,audio/wav,.wav,audio/mpeg,.mp3,video/mp4,.mp4';
const MEDIA_ICONS = { image: FileImage, audio: FileAudio, video: FileVideo };

function SourceProgress({ doc, pdf, embeddingsEnabled, onRetry }: {
  doc: Doc; pdf: boolean; embeddingsEnabled: boolean; onRetry: (kind: 'extract' | 'embed') => Promise<void>;
}) {
  const [retrying, setRetrying] = useState(false);
  const extractionFailed = pdf && doc.status === 'failed';
  const indexingFailed = embeddingsEnabled && (!pdf || doc.status === 'ready') && doc.embedding_status === 'failed';
  if (extractionFailed || indexingFailed) {
    const kind = extractionFailed ? 'extract' : 'embed';
    const label = extractionFailed ? 'Retry processing' : 'Retry indexing';
    return <button type="button" className="icon-button" title={label} aria-label={`${label}: ${doc.filename}`}
      disabled={retrying} onClick={async () => {
        setRetrying(true);
        try { await onRetry(kind); } finally { setRetrying(false); }
      }}><RotateCw size={15} aria-hidden="true"/></button>;
  }
  const pending = pdf ? ['queued', 'processing'].includes(doc.status)
    : embeddingsEnabled && ['pending', 'queued', 'processing'].includes(doc.embedding_status ?? 'pending');
  if (!pending) return null;
  const label = pdf ? 'Processing PDF' : 'Preparing for search';
  return <span className="source-progress" role="img" aria-label={label} title={label}><Clock3 size={15} aria-hidden="true"/></span>;
}

async function api(url:string,options?:RequestInit) { const r=await fetch(url,options); const d=await r.json().catch(()=>null); if(!r.ok) throw new Error(d?.error||'Something went wrong'); return d; }
export default function Workspace({ initialId, email, embeddingsEnabled, initialDetail = null, initialError = '' }: {
  initialId: string; email: string; embeddingsEnabled: boolean; initialDetail?: Detail | null; initialError?: string;
}) {
  const router=useRouter(), id=initialId==='new'?null:initialId;
  const [detail,setDetail]=useState<Detail|null>(initialDetail), [error,setError]=useState(initialError);
  const [editing,setEditing]=useState(false), [deleteTarget,setDeleteTarget]=useState<DeleteTarget|null>(null);
  const [uploading,setUploading]=useState(false), [viewer,setViewer]=useState<PdfLocation|null>(null);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [searchDestination, setSearchDestination] = useState<{ messageId: string | null } | null>(null);
  const [health,setHealth]=useState<{worker:boolean;embeddings?:boolean}|null>(null);
  const [nameTarget, setNameTarget] = useState<NameTarget | null>(null);
  const [searchRevision, setSearchRevision] = useState(0);
  const documents = detail?.documents;
  const sourceNamesKey = useMemo(
    () => documents?.map(doc => `${doc.id}\0${doc.filename}`).join('\n') ?? '',
    [documents],
  );
  const sourceNames = useMemo(() => {
    if (!sourceNamesKey) return new Map<string, string>();
    return new Map(sourceNamesKey.split('\n').map(entry => {
      const sep = entry.indexOf('\0');
      return [entry.slice(0, sep), entry.slice(sep + 1)] as const;
    }));
  }, [sourceNamesKey]);
  const pdfSources = detail?.documents.filter(doc => !doc.source_type || doc.source_type === 'pdf') ?? [];
  const separatePdfChat = embeddingsEnabled || pdfSources.length !== detail?.documents.length;
  const file=useRef<HTMLInputElement>(null), transcript=useRef<HTMLDivElement>(null), composer=useRef<HTMLTextAreaElement>(null);
  const newButton=useRef<HTMLButtonElement>(null), followTranscript=useRef(true), detailVersion=useRef(0), refreshAbort=useRef<AbortController|null>(null);
  const readyDocs=useRef(readySnapshotKey(initialDetail?.documents ?? [])), skipInitialFetch=useRef(Boolean((initialDetail && initialDetail.id === id) || initialError));
  const chat = useNotebookChat(id, conversation => {
    detailVersion.current++;
    setDetail(current => current && { ...current, conversations: [conversation, ...current.conversations.filter(item => item.id !== conversation.id)] });
    setSearchRevision(revision => revision + 1);
  }, () => setSearchRevision(revision => revision + 1));
  const { messages, conversation, phase } = chat;
  const turn = latestTurn(messages);
  const canAct = !phase && !editing;
  const uploadLabel = uploading ? 'Uploading…' : embeddingsEnabled ? 'Add source' : 'Add PDF';
  const observeTranscriptEnd = useCallback((end: HTMLDivElement | null) => {
    if (!end) return;
    const observer = new IntersectionObserver(([entry]) => {
      setShowJumpToBottom(!entry.isIntersecting);
    }, { root: end.parentElement, rootMargin: '0px 0px 32px' });
    observer.observe(end);
    return () => observer.disconnect();
  }, []);
  const refresh=useCallback(async()=>{
    if(!id)return;
    refreshAbort.current?.abort();
    const controller=new AbortController();
    refreshAbort.current=controller;
    const version=++detailVersion.current;
    await api(`/api/notebooks/${id}`,{signal:controller.signal}).then(result=>{
      if(version===detailVersion.current) {
        const nextReady = readySnapshotKey(result.documents as Doc[]);
        if (readyDocs.current && readyDocs.current !== nextReady) setSearchRevision(revision => revision + 1);
        readyDocs.current = nextReady;
        setDetail(result);
      }
    }).catch(e=>{
      if(!controller.signal.aborted&&version===detailVersion.current)setError(e instanceof Error?e.message:'Unable to load workspace');
    });
  },[id]);
  const pendingWork = hasPendingWork(detail, embeddingsEnabled);
  useEffect(() => {
    if (skipInitialFetch.current) {
      skipInitialFetch.current = false;
      return;
    }
    void refresh();
    return () => refreshAbort.current?.abort();
  }, [refresh]);
  useEffect(() => {
    if (!id || !pendingWork) return;
    const poll = () => { if (document.visibilityState === 'visible') void refresh(); };
    const timer = setInterval(poll, 5000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [id, pendingWork, refresh]);
  useEffect(()=>{async function check(){try{setHealth(await api('/api/health'));}catch{setHealth(null)}} void check();const t=setInterval(check,30000);return()=>clearInterval(t)},[]);
  useEffect(()=>{if(transcript.current&&followTranscript.current)transcript.current.scrollTop=messages.length?transcript.current.scrollHeight:0},[messages]);
  useEffect(() => {
    if (!searchDestination) return;
    const { messageId } = searchDestination;
    const message = messageId ? document.getElementById(`chat-message-${messageId}`) : null;
    const target = message ?? transcript.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: message ? 'center' : 'nearest' });
  }, [searchDestination]);
  async function openSearchConversation({ conversation_id, message_id }: ConversationSearchHit) {
    if (!canAct) return;
    const followed = followTranscript.current;
    followTranscript.current = !message_id;
    if (await chat.open(conversation_id)) setSearchDestination({ messageId: message_id });
    else followTranscript.current = followed;
  }
  async function saveName(target: NameTarget, name: string) {
    if (target.kind === 'create') {
      const book = await createNotebook(name);
      router.push(`/notebooks/${book.id}`);
      router.refresh();
      return;
    }
    if (target.kind === 'notebook') {
      await renameNotebook(target.id, name);
      await refresh();
      return;
    }

    const patchName = (collection: string, body: {filename: string} | {title: string}) =>
      api(`/api/${collection}/${target.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    if (target.kind === 'source') {
      const { filename }: Pick<Doc, 'filename'> = await patchName('documents', { filename: name });
      detailVersion.current++;
      setDetail(current => current && { ...current, documents: current.documents.map(doc => doc.id === target.id ? { ...doc, filename } : doc) });
      // The combined overview's revision includes the names of its sources.
      void refresh();
    } else {
      const { title }: Pick<Conversation, 'title'> = await patchName('conversations', { title: name });
      detailVersion.current++;
      setDetail(current => current && { ...current, conversations: current.conversations.map(item => item.id === target.id ? { ...item, title } : item) });
    }
    setSearchRevision(revision => revision + 1);
  }
  async function upload(e:React.ChangeEvent<HTMLInputElement>){const f=e.target.files?.[0];if(!f||!id)return;setUploading(true);setError('');try{const form=new FormData();form.set('file',f);form.set('notebookId',id);await api('/api/documents',{method:'POST',body:form});setSearchRevision(revision=>revision+1);await refresh();}catch(e){setError(e instanceof Error?e.message:'Upload failed');}finally{setUploading(false);e.target.value='';}}
  async function retry(documentId:string,kind:'extract'|'summary'|'embed'){try{await api(`/api/documents/${documentId}/retry`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind})});await refresh();}catch(e){setError(e instanceof Error ? e.message : 'Couldn’t retry. Try again.');}}
  function startConversation() {
    chat.reset();
    setEditing(false);
    followTranscript.current = true;
    composer.current?.focus();
  }
  async function confirmDelete(target: DeleteTarget) {
    if (target.kind === 'notebook') {
      await deleteNotebook(target.id);
      router.push('/');
      router.refresh();
      return;
    }
    if (target.kind === 'document') {
      await api(`/api/documents/${target.id}`, { method: 'DELETE' });
      setSearchRevision(revision => revision + 1);
      await refresh();
      return;
    }
    await api(`/api/conversations/${target.id}`, { method: 'DELETE' });
    detailVersion.current++;
    setDetail(current => current && { ...current, conversations: current.conversations.filter(item => item.id !== target.id) });
    setSearchRevision(revision => revision + 1);
    if (conversation === target.id) {
      chat.reset();
      followTranscript.current = true;
    }
    requestAnimationFrame(() => newButton.current?.focus());
  }
  const retryAnswer = useCallback(() => {
    if (turn && canAct) {
      followTranscript.current = true;
      void chat.generate({ action: 'retry', questionId: turn.question.id });
    }
  }, [turn, canAct, chat]);
  function send(event: React.FormEvent) {
    event.preventDefault();
    const question = chat.question.trim();
    if (question && canAct) {
      followTranscript.current = true;
      void chat.generate({ action: 'send', question });
    }
  }
  function jumpToBottom() {
    const scroller = transcript.current;
    if (!scroller) return;
    followTranscript.current = true;
    scroller.focus({ preventScroll: true });
    scroller.scrollTop = scroller.scrollHeight;
  }
  return <div className="app">
    <WorkspaceHeader email={email} navigation={<>
      <Link className="brand-icon" href="/" aria-label="All notebooks" title="All notebooks"><BookOpen size={20} strokeWidth={1.7} aria-hidden="true"/></Link>
      <NotebookSwitcher currentId={id} currentTitle={detail?.title}/>
    </>} search={id ? <NotebookContentSearch notebookId={id} revision={searchRevision} onOpenPdf={setViewer}
      onOpenConversation={openSearchConversation} canOpenConversation={canAct}/> : undefined}
      actions={<button type="button" className="icon-button" aria-label="Create notebook" title="Create notebook" onClick={()=>setNameTarget({ kind: 'create' })}><Plus size={19} aria-hidden="true"/></button>}/>
    <main className="workspace">
      {health&&!health.worker&&<p className="notice toast">Processing service is offline. Uploads will wait until it starts.</p>}
      {health?.worker&&embeddingsEnabled&&health.embeddings===false&&<p className="notice toast">Source indexing is paused. Keyword search is still available.</p>}
      {error&&<div className="error toast" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={()=>setError('')}><X size={14}/></button></div>}
      {!id?<section className="placeholder"><NotebookPlate/><h1>Create your first notebook</h1><p className="muted">Keep PDFs and questions about them in one place.</p><button className="primary" onClick={()=>setNameTarget({ kind: 'create' })}><Plus size={16}/> Create notebook</button></section>
        :!detail||detail.id!==id?(error?null:<p className="placeholder muted" role="status">Loading notebook…</p>):<>
        <div className="work-grid"><div className="workspace-sidebar"><section className="panel sources"><div className="panel-head">
          <div className="panel-title"><h2>Sources</h2><span className="count" aria-label={`${detail.documents.length} sources`}>{detail.documents.length}</span></div>
          <button type="button" className="icon-button" onClick={()=>file.current?.click()} disabled={uploading}
            aria-label={uploadLabel} title={uploadLabel} aria-describedby={embeddingsEnabled ? 'source-formats' : undefined}>
            {uploading ? <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden="true"/> : <Upload size={16} aria-hidden="true"/>}
          </button>
          <span className="sr-only" role="status">{uploading ? uploadLabel : ''}</span>
          {embeddingsEnabled && <span id="source-formats" className="sr-only">PDF, JPEG, PNG, WAV, MP3, or MP4</span>}
          <input ref={file} hidden type="file" accept={embeddingsEnabled ? `${PDF_ACCEPT},${MEDIA_ACCEPT}` : PDF_ACCEPT} onChange={upload}/>
        </div>
          <div className="panel-body">
            {!detail.documents.length ? <div className="empty source-empty"><div className="icon-tile"><FileText size={23} aria-hidden="true"/></div>
              <h3>No sources yet</h3><p>{embeddingsEnabled ? 'Add a file to start exploring.' : 'Add a PDF to start exploring.'}</p></div>
              : detail.documents.map(doc => {
                const MediaIcon = doc.source_type && doc.source_type !== 'pdf' ? MEDIA_ICONS[doc.source_type] : undefined;
                const Icon = MediaIcon ?? FileText;
                const label = <><Icon size={18} aria-hidden="true"/><span className="doc-filename">{doc.filename}</span></>;
                return <article className="document" key={doc.id}>
                  {MediaIcon ? <a className="source-link" title={`${doc.filename} (opens in a new tab)`} aria-label={`Open original: ${doc.filename} (new tab)`}
                    href={`/api/documents/${encodeURIComponent(doc.id)}/file`} target="_blank" rel="noopener noreferrer">{label}</a>
                    : <button type="button" className="source-link" title={doc.filename} aria-label={`Open PDF: ${doc.filename}`}
                      onClick={() => setViewer({documentId:doc.id,filename:doc.filename,page:1})}>{label}</button>}
                  <div className="row-actions">
                    <SourceProgress doc={doc} pdf={!MediaIcon} embeddingsEnabled={embeddingsEnabled} onRetry={kind => retry(doc.id, kind)}/>
                    <button type="button" className="icon-button document-rename" title="Rename source" aria-label={`Rename source: ${doc.filename}`}
                      onClick={() => setNameTarget({ kind: 'source', id: doc.id, name: doc.filename })}><Pencil size={15} aria-hidden="true"/></button>
                    <button type="button" className="icon-button document-delete" title="Delete document" aria-label={`Delete document: ${doc.filename}`}
                      onClick={() => setDeleteTarget({ kind: 'document', id: doc.id, title: doc.filename })}><Trash2 size={15} aria-hidden="true"/></button>
                  </div>
                </article>;
              })}
          </div>
        </section>
        <nav className="panel conversation-panel" aria-labelledby="conversation-heading">
          <div className="panel-head">
            <h2 id="conversation-heading">Conversations</h2>
            <button ref={newButton} type="button" className="icon-button" aria-label="New conversation" title="New conversation"
              disabled={!canAct} onClick={startConversation}>
              <SquarePen size={16} aria-hidden="true"/>
            </button>
          </div>
          {detail.conversations.length ? <ul className="conversation-list">{detail.conversations.map(item => <li className="conversation-row" data-current={item.id === conversation} key={item.id}>
            <button type="button" className="conversation-link" title={item.title} aria-current={item.id === conversation ? 'true' : undefined}
              disabled={!canAct} onClick={() => { followTranscript.current = true; void chat.open(item.id); }}>
              <MessageSquare size={16} aria-hidden="true"/><span>{item.title}</span>
            </button>
            <div className="row-actions">
              <button type="button" className="icon-button conversation-rename" title="Rename conversation" aria-label={`Rename conversation: ${item.title}`}
                disabled={!canAct} onClick={() => setNameTarget({ kind: 'conversation', id: item.id, name: item.title })}><Pencil size={15} aria-hidden="true"/></button>
              <button type="button" className="icon-button conversation-delete" title="Delete conversation" aria-label={`Delete conversation: ${item.title}`}
                disabled={!canAct} onClick={() => setDeleteTarget({ kind: 'conversation', id: item.id, title: item.title })}><Trash2 size={15} aria-hidden="true"/></button>
            </div>
          </li>)}</ul> : <p className="conversation-empty">Ask a question to start a conversation.</p>}
        </nav></div>
        <section className="chat" aria-labelledby="notebook-title">
          <div ref={transcript} className="messages" tabIndex={-1} onScroll={event => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
            followTranscript.current = scrollHeight - scrollTop - clientHeight < 60;
          }}>
            <div className="notebook-card">
              <header className="title-row"><h1 id="notebook-title">{detail.title}</h1>
                <div className="title-actions"><button className="icon-button" title="Rename notebook" aria-label="Rename notebook" onClick={()=>setNameTarget({ kind: 'notebook', id: detail.id, name: detail.title })}><Pencil size={16}/></button><button className="icon-button" title="Delete notebook" aria-label="Delete notebook" onClick={() => setDeleteTarget({ kind: 'notebook', id: detail.id, title: detail.title })}><Trash2 size={16}/></button></div>
              </header>
              <NotebookOverview key={`${id}:${detail.overview.revision}`} notebookId={id} overview={detail.overview} sourceCount={pdfSources.length}
                failedSources={pdfSources.filter(doc=>doc.status==='ready'&&doc.summary_status==='failed')}
                onRetrySource={docId=>void retry(docId,'summary')} onSourcesChanged={refresh}/>
            </div>
            {phase === 'loading' ? <p className="empty chat-empty" role="status">Opening conversation…</p>
              : messages.map((message, index) => {
                  if (message.role === 'assistant') {
                    const streaming = phase === 'generating' && index === messages.length - 1;
                    return <ResponseMessage key={message.id} message={message} streaming={streaming} thinking={streaming && !message.content}
                      sourceNames={sourceNames} onCitation={setViewer} onRetry={canAct && message.id === turn?.answer?.id ? retryAnswer : undefined}/>;
                  }
                  const latest = message.id === turn?.question.id;
                  return <div className="message user" key={message.id} id={`chat-message-${message.id}`} tabIndex={-1}>
                    <span className="sr-only">You</span>
                    {latest && editing ? <QuestionEditor value={message.content} onCancel={() => {
                      setEditing(false);
                      requestAnimationFrame(() => transcript.current?.querySelector<HTMLButtonElement>('.edit-question-button')?.focus());
                    }} onSave={text => {
                      setEditing(false);
                      followTranscript.current = true;
                      void chat.generate({ action: 'edit', questionId: message.id, question: text });
                    }}/> : <>
                      <span className="message-text">{message.content}</span>
                      <div className="message-actions user-message-actions">
                        {latest && canAct && !turn?.answer && <MessageRetryButton onClick={retryAnswer}/>}
                        <MessageCopyButton label="Copy question" getText={() => message.content}/>
                        {latest && canAct && <MessageEditButton onClick={() => setEditing(true)}/>}
                      </div>
                    </>}
                  </div>;
                })}
            <div ref={observeTranscriptEnd} className="transcript-end" aria-hidden="true"/>
          </div>
          <div className="chat-composer">
            {showJumpToBottom && <button type="button" className="chat-jump" aria-label="Go to bottom" title="Go to bottom" onClick={jumpToBottom}>
              <ChevronDown size={18} aria-hidden="true"/>
            </button>}
            {chat.error && <p className="error chat-feedback" role="alert">{chat.error}</p>}
            <p className={`chat-feedback${chat.status ? ' muted' : ' sr-only'}`} role="status">{chat.status}</p>
            <form className="chat-form" onSubmit={send}>
              <textarea ref={composer} rows={1} aria-label={separatePdfChat ? 'Question about your PDFs' : 'Question about your sources'}
                placeholder="Ask a question…" maxLength={QUESTION_LIMIT}
                disabled={phase === 'loading' || editing} value={chat.question} onChange={event => chat.setQuestion(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    if (canAct) event.currentTarget.form?.requestSubmit();
                  }
                }}/>
              {phase === 'generating' ? <button type="button" className="chat-stop" aria-label="Stop generation" title="Stop generation" onClick={() => { chat.stop(); composer.current?.focus(); }}>
                <Square size={13} fill="currentColor" aria-hidden="true"/>
              </button> : <button type="submit" className="primary chat-send" disabled={!canAct || !chat.question.trim()} aria-label="Send question" title="Send question"><ArrowUp size={18} aria-hidden="true"/></button>}
            </form>
            <p className="hint">Check cited pages for context.</p>
          </div>
        </section></div>
      </>}
    </main>
    {nameTarget && <NameDialog kind={nameTarget.kind === 'create' ? 'notebook' : nameTarget.kind}
      current={nameTarget.kind === 'create' ? null : nameTarget.name} onSave={name => saveName(nameTarget, name)} onClose={() => setNameTarget(null)}/>}
    {deleteTarget && <DeleteDialog kind={deleteTarget.kind} title={deleteTarget.title} onDelete={() => confirmDelete(deleteTarget)} onClose={() => setDeleteTarget(null)}/>}
    {viewer&&<Viewer key={viewer.documentId} documentId={viewer.documentId} filename={viewer.filename} initialPage={viewer.page} onClose={()=>setViewer(null)}/>}
  </div>;
}
