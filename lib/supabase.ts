import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { overviewSnapshot, type OverviewDocument } from './notebook-overview';
import type { NotebookSummary } from './notebooks';

export type EmbeddingStatus = 'pending' | 'queued' | 'processing' | 'ready' | 'failed';
export type NotebookDocument = {
  id: string;
  filename: string;
  source_type?: 'pdf' | 'image' | 'audio' | 'video';
  status: string;
  error: string | null;
  summary_status: string;
  page_count: number | null;
  embedding_status?: EmbeddingStatus;
  embedding_error?: string | null;
};
export type NotebookDetail = {
  id: string;
  title: string;
  documents: NotebookDocument[];
  conversations: { id: string; title: string }[];
  overview: { revision: string | null; included: number; pending: number };
};
type DetailDocument = NotebookDocument & OverviewDocument;

type NotebookRows = {
  switcher: NotebookSummary & { user_id: string; updated_at: string };
  dashboard: NotebookSummary & { documents: { count: number }[] };
};
const notebookColumns = {
  switcher: '*',
  dashboard: 'id,title,created_at,documents(count)',
} as const;

export async function supabase() {
  const jar = await cookies();
  return createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    cookies: { getAll: () => jar.getAll(), setAll: (items) => { try { items.forEach(({name,value,options}) => jar.set(name,value,options)); } catch { /* Server components cannot write cookies. */ } } },
  });
}
export async function authenticated() {
  const db = await supabase();
  const { data: { user }, error } = await db.auth.getUser();
  if (error || !user) return null;
  return { db, user };
}

export async function listNotebooks<Mode extends keyof NotebookRows>(db: Awaited<ReturnType<typeof supabase>>, mode: Mode) {
  const notebooks: NotebookRows[Mode][] = [];
  const pageSize = 1000;
  let total = 0;
  do {
    const offset = notebooks.length;
    const { data, error, count } = await db.from('notebooks')
      .select(notebookColumns[mode], offset === 0 ? { count: 'exact' } : undefined)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + pageSize - 1)
      .returns<NotebookRows[Mode][]>();
    if (error) return { data: null, error };
    if (!data?.length) break;
    notebooks.push(...data);
    if (count !== null) total = count;
  } while (notebooks.length < total);
  return { data: notebooks, error: null };
}

export async function loadNotebookDetail(
  db: Awaited<ReturnType<typeof supabase>>,
  id: string,
): Promise<{ data: NotebookDetail | null; error: unknown }> {
  const { data, error } = await db.from('notebooks')
    .select('id,title,documents(id,filename,source_type,status,error,summary_status,page_count,embedding_status,embedding_error,summaries(content)),conversations(id,title)')
    .order('created_at', { referencedTable: 'documents', ascending: true })
    .order('id', { referencedTable: 'documents', ascending: true })
    .order('created_at', { referencedTable: 'conversations', ascending: false })
    .eq('id', id)
    .maybeSingle();
  if (error || !data) return { data: null, error };
  const rows = (data.documents ?? []) as DetailDocument[];
  const { revision, included, pending } = overviewSnapshot(rows);
  const documents: NotebookDocument[] = rows.map(({ id, filename, source_type, status, error, summary_status, page_count, embedding_status, embedding_error }) => (
    { id, filename, source_type, status, error, summary_status, page_count, embedding_status, embedding_error }
  ));
  return { data: { id: data.id, title: data.title, documents, conversations: data.conversations ?? [], overview: { revision, included, pending } }, error: null };
}
