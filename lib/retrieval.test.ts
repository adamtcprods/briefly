import { expect, test } from 'bun:test';
import { createServerClient } from '@supabase/ssr';
import { EMBEDDING_DIMENSION, EMBEDDING_SPACE } from './embedding';
import { sourceSearchHref, sourceSearchLocation, type NotebookSearchResults } from './notebook-content-search';
import { findInNotebook, searchChatChunks, searchSemanticHits } from './retrieval';

const n = 'test-notebook';
const signal = new AbortController().signal;
const vector = { space: EMBEDDING_SPACE, query_embedding: JSON.stringify(Array.from({ length: EMBEDDING_DIMENSION }, (_, i) => Number(i === 0))) } as const;
const chunk = { chunk_id: 'chunk', document_id: 'doc', filename: 'file.pdf', page_number: 2, content: 'excerpt', rank: 1 };

function testClient(handle: (name: string, args: unknown) => Response) {
  return createServerClient('https://example.test', 'test-key', {
    cookies: { getAll: () => [], setAll: () => {} },
    global: { fetch: Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const name = new URL(String(input)).pathname.split('/').at(-1)!;
      return handle(name, JSON.parse(String(init?.body)));
    }, { preconnect: () => {} }) },
  });
}

test('chat uses the pinned query space for hybrid PDF retrieval', async () => {
  const db = testClient((name, args) => {
    expect(name).toBe('search_chunks_hybrid');
    expect(args).toEqual({ n, query_text: 'test', result_limit: 8, ...vector });
    return Response.json([chunk]);
  });
  expect(await searchChatChunks(db, n, 'test', signal, async () => vector)).toEqual([chunk]);
});

test('chat keeps lexical retrieval when disabled, offline, or deployed before the RPC', async () => {
  for (const embed of [async () => null, async () => { throw new Error('offline'); }, async () => vector]) {
    const db = testClient((name, args) => {
      if (name === 'search_chunks_hybrid') return Response.json({ message: 'RPC not installed' }, { status: 404 });
      expect(name).toBe('search_chunks');
      expect(args).toEqual({ n, query_text: 'test', result_limit: 8 });
      return Response.json([chunk]);
    });
    expect(await searchChatChunks(db, n, 'test', signal, embed)).toEqual([chunk]);
  }
});

test('chat broadens a natural-language question only after retrieval finds no matches', async () => {
  for (const embed of [async () => null, async () => vector]) {
    const calls: { name: string; query: string }[] = [];
    const db = testClient((name, args) => {
      const query = (args as { query_text: string }).query_text;
      calls.push({ name, query });
      return Response.json(query === 'teach OR me OR how OR to OR do OR loops' ? [chunk] : []);
    });
    expect(await searchChatChunks(db, n, 'Teach me how to do loops', signal, embed)).toEqual([chunk]);
    expect(calls.at(-1)).toEqual({ name: 'search_chunks', query: 'teach OR me OR how OR to OR do OR loops' });
    expect(calls.filter(call => call.query.includes(' OR '))).toHaveLength(1);
  }
});

test('chat does not broaden a single-word query', async () => {
  let calls = 0;
  const db = testClient(() => { calls++; return Response.json([]); });
  expect(await searchChatChunks(db, n, 'loops', signal, async () => null)).toEqual([]);
  expect(calls).toBe(1);
});

test('notebook search returns video-audio source references rather than fabricated text', async () => {
  const hit = { chunk_id: null, document_id: 'video-id', filename: 'test.mp4', source_kind: 'video_audio',
    modality: 'audio', page_number: null, start_ms: 10000, end_ms: 13700, content: null, score: 0.75 } as const;
  const db = testClient((name, args) => {
    expect(name).toBe('search_embeddings');
    expect(args).toEqual({ n, result_limit: 5, filter_modality: 'audio', ...vector });
    return Response.json([hit]);
  });
  expect(await searchSemanticHits(db, n, vector, 5, 'audio', signal)).toEqual([
    { ...hit, file_url: '/api/documents/video-id/file' },
  ]);
});

const lexical: NotebookSearchResults = {
  sources: [
    { document_id: 'doc-name', filename: 'Tides.pdf', source_type: 'pdf', source_kind: 'filename', page_number: null, start_ms: null, end_ms: null, excerpt: null },
    { document_id: 'doc-page', filename: 'Field notes.pdf', source_type: 'pdf', source_kind: 'pdf_chunk', page_number: 2, start_ms: null, end_ms: null, excerpt: 'The ocean tide...' },
  ],
  conversations: [{ conversation_id: 'conversation', title: 'Past discussion', message_id: 'answer', excerpt: 'The tides are caused by…' }],
};
const wave = { chunk_id: null, document_id: 'video-id', filename: 'ocean.mp4', source_kind: 'video_audio',
  modality: 'audio', page_number: null, start_ms: 12500, end_ms: 20000, content: null, score: 0.76 } as const;

test('unified search keeps keyword excerpts and adds distinct relevant media and PDF locations', async () => {
  const db = testClient((name, args) => {
    if (name === 'search_notebook_text') {
      expect(args).toEqual({ n, query_text: 'tide', result_limit: 8 });
      return Response.json(lexical);
    }
    expect(name).toBe('search_embeddings');
    expect(args).toEqual({ n, result_limit: 20, filter_modality: null, ...vector });
    return Response.json([
      { ...wave, document_id: 'doc-page', source_kind: 'pdf_page', modality: 'image', page_number: 2, start_ms: null, end_ms: null, score: 0.91 },
      wave,
      { ...wave, document_id: 'doc-page', filename: 'Field notes.pdf', source_kind: 'pdf_page', modality: 'image', page_number: 3, start_ms: null, end_ms: null, score: 0.72 },
      { ...wave, document_id: 'irrelevant', score: 0.55 },
    ]);
  });
  const results = await findInNotebook(db, n, 'tide', signal, async () => vector);
  expect(results.conversations).toEqual(lexical.conversations);
  expect(results.sources.slice(0, 2)).toEqual(lexical.sources);
  expect(results.sources.map(sourceSearchHref)).toEqual([
    '/api/documents/doc-name/file', '/api/documents/doc-page/file#page=2', '/api/documents/video-id/file#t=12.5', '/api/documents/doc-page/file#page=3',
  ]);
  expect(sourceSearchLocation(results.sources[2])).toBe('Video audio at 0:12');
});

test('unified search still finds conversation bodies and sources if embeddings are off or unavailable', async () => {
  for (const embed of [async () => null, async () => { throw new Error('offline'); }, async () => vector]) {
    const db = testClient(name => name === 'search_notebook_text' ? Response.json(lexical) : new Response(null, { status: 503 }));
    expect(await findInNotebook(db, n, 'tide', signal, embed)).toEqual(lexical);
  }
});

test('unified search does not start retrieval when the request has been cancelled', async () => {
  const db = testClient(() => { throw new Error('Unexpected request'); });
  await expect(findInNotebook(db, n, 'tide', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
});
