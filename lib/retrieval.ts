import { queryEmbedding, type QueryVector } from './embedding';
import type { NotebookSearchResults, SourceSearchHit } from './notebook-content-search';
import type { supabase } from './supabase';

type Database = Awaited<ReturnType<typeof supabase>>;

type ChunkMatch = {
  chunk_id: string;
  document_id: string;
  filename: string;
  page_number: number;
  content: string;
  rank: number;
};

export type SearchModality = 'text' | 'image' | 'audio';
type SemanticMatch = {
  chunk_id: string | null;
  document_id: string;
  filename: string;
  source_kind: 'pdf_chunk' | 'pdf_page' | 'image' | 'audio' | 'video_frame' | 'video_audio';
  modality: SearchModality;
  page_number: number | null;
  start_ms: number | null;
  end_ms: number | null;
  content: string | null;
  score: number;
};

export async function searchChatChunks(db: Database, notebookId: string, text: string, signal: AbortSignal, embed = queryEmbedding) {
  const params = { n: notebookId, query_text: text, result_limit: 8 };
  try {
    const vector = await embed({ body: text, type: 'text/plain' }, { signal });
    signal.throwIfAborted();
    if (vector) {
      const { data, error } = await db.rpc('search_chunks_hybrid', { ...params, ...vector })
        .abortSignal(signal);
      signal.throwIfAborted();
      if (!error && Array.isArray(data) && data.length) return data as ChunkMatch[];
    }
  } catch {
    // Embedding errors and unavailable hybrid retrieval must not break legacy chat.
    signal.throwIfAborted();
  }

  signal.throwIfAborted();
  const { data, error } = await db.rpc('search_chunks', params).abortSignal(signal);
  signal.throwIfAborted();
  if (error || !Array.isArray(data)) throw new Error('Could not search your sources. Try again.');
  if (data.length) return data as ChunkMatch[];

  // Natural-language questions often include words like “teach” that are absent from
  // the source. Only broaden an empty search; rank remains PostgreSQL's FTS rank.
  const terms = [...new Set((text.match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(term => term.toLowerCase()).filter(term => term.length > 1 && term !== 'or'))].slice(0, 32);
  if (terms.length < 2) return [];
  const relaxed = await db.rpc('search_chunks', { ...params, query_text: terms.join(' OR ') }).abortSignal(signal);
  signal.throwIfAborted();
  if (relaxed.error || !Array.isArray(relaxed.data)) throw new Error('Could not search your sources. Try again.');
  return relaxed.data as ChunkMatch[];
}

export async function searchSemanticHits(db: Database, notebookId: string, vector: QueryVector, limit: number, modality: SearchModality | null, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data, error } = await db.rpc('search_embeddings', {
    n: notebookId, ...vector, result_limit: limit, filter_modality: modality,
  }).abortSignal(signal);
  signal.throwIfAborted();
  if (error || !Array.isArray(data)) throw new Error('Could not search your sources. Try again.');
  return (data as SemanticMatch[]).map(hit => ({ ...hit, file_url: `/api/documents/${encodeURIComponent(hit.document_id)}/file` }));
}

const NOTEBOOK_RESULT_LIMIT = 8;
// A conservative floor for optional matches, not a calibrated confidence score.
const NOTEBOOK_SIMILARITY_FLOOR = 0.65;

function semanticSource(hit: SemanticMatch): SourceSearchHit {
  const { document_id, filename, source_kind, page_number, start_ms, end_ms } = hit;
  const source_type = source_kind === 'pdf_chunk' || source_kind === 'pdf_page' ? 'pdf'
    : source_kind === 'video_frame' || source_kind === 'video_audio' ? 'video'
      : source_kind;
  const text = hit.content?.replace(/\s+/g, ' ').trim();
  const excerpt = text && text.length > 240 ? `${text.slice(0, 239).trimEnd()}…` : text || null;
  return { document_id, filename, source_type, source_kind, page_number, start_ms, end_ms, excerpt };
}

async function searchNotebookEmbeddings(db: Database, notebookId: string, query: string, signal: AbortSignal, embed: typeof queryEmbedding) {
  // Keep optional inference from holding up keyword results when the local worker is busy.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1800)]);
  try {
    const vector = await embed({ type: 'text/plain', body: query }, { signal: deadline });
    if (!vector) return [];
    const hits = await searchSemanticHits(db, notebookId, vector, 20, null, deadline);
    return hits.filter(hit => Number.isFinite(hit.score) && hit.score >= NOTEBOOK_SIMILARITY_FLOOR).map(semanticSource);
  } catch {
    signal.throwIfAborted();
    return [];
  }
}

function sourceLocationKey(hit: SourceSearchHit) {
  // Treat PDF text and rendered images from the same page as one location. Video tracks remain distinct.
  const location = hit.page_number !== null ? `page:${hit.page_number}`
    : hit.start_ms !== null ? `${hit.source_kind}:${hit.start_ms}` : 'original';
  return `${hit.document_id}:${location}`;
}

export async function findInNotebook(db: Database, notebookId: string, query: string, signal: AbortSignal, embed = queryEmbedding): Promise<NotebookSearchResults> {
  signal.throwIfAborted();
  const optional = new AbortController();
  try {
    const [text, semantic] = await Promise.all([
      db.rpc('search_notebook_text', { n: notebookId, query_text: query, result_limit: NOTEBOOK_RESULT_LIMIT }).abortSignal(signal),
      searchNotebookEmbeddings(db, notebookId, query, AbortSignal.any([signal, optional.signal]), embed),
    ]);
    signal.throwIfAborted();
    const lexical = text.data as NotebookSearchResults | null;
    if (text.error || !Array.isArray(lexical?.sources) || !Array.isArray(lexical?.conversations)) {
      throw new Error('Could not search this notebook. Try again.');
    }
    const sources: SourceSearchHit[] = [];
    const seen = new Set<string>();
    // Preserve the strongest keyword hits and leave room for distinct semantic matches.
    const keywordPriority = NOTEBOOK_RESULT_LIMIT / 2;
    const keywordLocations = new Set(lexical.sources.map(sourceLocationKey));
    const novel = semantic.filter(hit => !keywordLocations.has(sourceLocationKey(hit)));
    for (const hit of [...lexical.sources.slice(0, keywordPriority), ...novel, ...lexical.sources.slice(keywordPriority)]) {
      const key = sourceLocationKey(hit);
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push(hit);
      if (sources.length === NOTEBOOK_RESULT_LIMIT) break;
    }
    return { sources, conversations: lexical.conversations.slice(0, NOTEBOOK_RESULT_LIMIT) };
  } finally {
    optional.abort();
  }
}
