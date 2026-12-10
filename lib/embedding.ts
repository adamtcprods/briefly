import type { QueryMediaType } from './media';

export const EMBEDDING_SPACE = 'embeddinggemma-2-ud-q4-k-xl-mean-v1';
export const EMBEDDING_DIMENSION = 768;
export const MAX_QUERY_MEDIA_BYTES = 4 * 1024 * 1024;

export type EmbeddingInput = { body: string; type: 'text/plain' } | { body: ArrayBuffer; type: QueryMediaType };
export type QueryVector = { query_embedding: string; space: typeof EMBEDDING_SPACE };

type Env = Record<string, string | undefined>;

export function embeddingsEnabled(env: Env = process.env) {
  return !!env.EMBEDDING_BASE_URL?.trim();
}

function timeoutMs(env: Env) {
  const milliseconds = Number(env.EMBEDDING_TIMEOUT_SECONDS) * 1000;
  return Number.isFinite(milliseconds) && milliseconds >= 1 && milliseconds <= 2_147_483_647
    ? Math.floor(milliseconds)
    : 15_000;
}

export class EmbeddingError extends Error {
  constructor(readonly status: number) { super('Could not embed the search query'); }
}

export async function queryEmbedding(input: EmbeddingInput, {
  signal, env = process.env, fetcher = fetch,
}: { signal?: AbortSignal; env?: Env; fetcher?: (url: string, init: RequestInit) => Promise<Response> } = {}): Promise<QueryVector | null> {
  signal?.throwIfAborted();
  if (!embeddingsEnabled(env) || !env.PROCESSOR_SHARED_SECRET) return null;
  const base = (env.PYTHON_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const timeout = AbortSignal.timeout(timeoutMs(env));
  try {
    const response = await fetcher(`${base}/embedding`, {
      method: 'POST', body: input.body, cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': input.type, Authorization: `Bearer ${env.PROCESSOR_SHARED_SECRET}` },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new EmbeddingError(response.status);
    const payload = await response.json();
    signal?.throwIfAborted();
    timeout.throwIfAborted();
    if (payload?.space !== EMBEDDING_SPACE || !Array.isArray(payload.embedding) ||
        payload.embedding.length !== EMBEDDING_DIMENSION || !payload.embedding.every(Number.isFinite) ||
        Math.abs(Math.hypot(...payload.embedding) - 1) > 1e-5) {
      throw new EmbeddingError(502);
    }
    return { query_embedding: JSON.stringify(payload.embedding), space: EMBEDDING_SPACE };
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new EmbeddingError(504);
    throw error instanceof EmbeddingError ? error : new EmbeddingError(502);
  }
}
