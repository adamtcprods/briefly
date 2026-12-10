import { NextResponse } from 'next/server';
import { EmbeddingError, embeddingsEnabled, queryEmbedding } from '@/lib/embedding';
import { parseNotebookSearch, SearchRequestError } from '@/lib/notebook-search';
import { searchSemanticHits } from '@/lib/retrieval';
import { authenticated } from '@/lib/supabase';
import { isUuid } from '@/lib/validation';

export const runtime = 'nodejs';

const headers = { 'Cache-Control': 'private, no-store' };
const failure = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticated();
  if (!auth) return failure('Unauthorized', 401);
  const { id } = await params;
  if (!isUuid(id)) return failure('Invalid notebook.', 400);
  if (request.signal.aborted) return new Response(null, { status: 499 });
  const { data: notebook } = await auth.db.from('notebooks').select('id').eq('id', id).abortSignal(request.signal).maybeSingle();
  if (request.signal.aborted) return new Response(null, { status: 499 });
  if (!notebook) return failure('Notebook not found.', 404);
  if (!embeddingsEnabled()) return failure('Semantic search is not enabled.', 503);

  try {
    const { input, modality, limit } = await parseNotebookSearch(request);
    const vector = await queryEmbedding(input, { signal: request.signal });
    if (!vector) return failure('Semantic search is unavailable.', 503);
    const hits = await searchSemanticHits(auth.db, notebook.id, vector, limit, modality, request.signal);
    return NextResponse.json({ hits }, { headers });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof SearchRequestError) return failure(error.message, error.status);
    if (error instanceof EmbeddingError) {
      if (error.status === 413) return failure('The search query is too large.', 413);
      if (error.status === 422) return failure('Invalid search input. Audio clips must be at most 10 seconds.', 422);
      if (error.status === 504) return failure('Semantic search timed out. Try again.', 504);
      if (error.status === 503) return failure('Semantic search is unavailable.', 503);
      return failure('Could not embed the search query. Try again.', 502);
    }
    return failure('Could not search your sources. Try again.', 500);
  }
}
