import { NextResponse } from 'next/server';
import { parseNotebookQuery, SearchRequestError } from '@/lib/notebook-search';
import { findInNotebook } from '@/lib/retrieval';
import { authenticated } from '@/lib/supabase';
import { isUuid } from '@/lib/validation';

const headers = { 'Cache-Control': 'private, no-store' };
const failure = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticated();
  if (!auth) return failure('Unauthorized', 401);
  const { id } = await params;
  if (!isUuid(id)) return failure('Notebook not found.', 404);

  const { signal } = request;
  try {
    signal.throwIfAborted();
    const query = await parseNotebookQuery(request);
    const { data: notebook, error } = await auth.db.from('notebooks').select('id').eq('id', id).abortSignal(signal).maybeSingle();
    signal.throwIfAborted();
    if (error) throw error;
    if (!notebook) return failure('Notebook not found.', 404);
    return NextResponse.json(await findInNotebook(auth.db, notebook.id, query, signal), { headers });
  } catch (error) {
    if (signal.aborted) return new Response(null, { status: 499, headers });
    if (error instanceof SearchRequestError) return failure(error.message, error.status);
    return failure('Could not search this notebook. Try again.', 500);
  }
}
