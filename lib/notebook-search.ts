import { QUESTION_LIMIT } from './chat';
import { MAX_QUERY_MEDIA_BYTES, type EmbeddingInput } from './embedding';
import { sniffMedia } from './media';
import { NOTEBOOK_SEARCH_QUERY_LIMIT } from './notebook-content-search';
import { BodyTooLargeError, boundedBody, MULTIPART_OVERHEAD_BYTES } from './request-body';
import type { SearchModality } from './retrieval';
import { cleanText } from './validation';

export class SearchRequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function options(modality: unknown, limit: unknown): { modality: SearchModality | null; limit: number } {
  if (modality != null && modality !== 'text' && modality !== 'image' && modality !== 'audio') {
    throw new SearchRequestError('Modality must be text, image, or audio.');
  }
  if (limit != null && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20)) {
    throw new SearchRequestError('Limit must be an integer from 1 to 20.');
  }
  return { modality: modality ?? null, limit: limit ?? 8 };
}

export async function parseNotebookQuery(request: Request): Promise<string> {
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new SearchRequestError('Use JSON to search this notebook.', 415);
  let body: unknown;
  try {
    body = await boundedBody(request, 4096).json();
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof BodyTooLargeError) throw new SearchRequestError('The search query is too large.', 413);
    throw new SearchRequestError('Invalid search request.');
  }
  const raw = body && typeof body === 'object' && 'query' in body ? body.query : undefined;
  const query = cleanText(raw, NOTEBOOK_SEARCH_QUERY_LIMIT);
  if (!query) {
    throw new SearchRequestError(`Enter a query of up to ${NOTEBOOK_SEARCH_QUERY_LIMIT} characters.`);
  }
  return query;
}

export async function parseNotebookSearch(request: Request): Promise<{ input: EmbeddingInput; modality: SearchModality | null; limit: number }> {
  const contentType = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  try {
    if (contentType === 'application/json') {
      const body = await boundedBody(request, 32 * 1024).json();
      const query = cleanText(body?.query, QUESTION_LIMIT);
      if (!query || typeof body?.query !== 'string' || body.query.length > QUESTION_LIMIT) {
        throw new SearchRequestError(`Enter a query of up to ${QUESTION_LIMIT} characters.`);
      }
      return { input: { type: 'text/plain', body: query }, ...options(body.modality, body.limit) };
    }
    if (contentType === 'multipart/form-data') {
      const form = await boundedBody(request, MAX_QUERY_MEDIA_BYTES + MULTIPART_OVERHEAD_BYTES).formData();
      const file = form.get('file');
      if (!(file instanceof File) || !file.size) throw new SearchRequestError('Select a PNG, JPEG, WAV, or MP3 query file.');
      if (file.size > MAX_QUERY_MEDIA_BYTES) throw new SearchRequestError('Query files must be no larger than 4 MiB.', 413);
      const limit = form.get('limit');
      const filters = options(form.get('modality'), typeof limit === 'string' && /^\d+$/.test(limit) ? Number(limit) : limit);
      const body = await file.arrayBuffer();
      const media = sniffMedia(new Uint8Array(body));
      if (!media || media.type === 'video/mp4') throw new SearchRequestError('Select a valid PNG, JPEG, WAV, or MP3 query file.');
      return { input: { body, type: media.type }, ...filters };
    }
    throw new SearchRequestError('Use JSON or multipart form data.', 415);
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof SearchRequestError) throw error;
    if (error instanceof BodyTooLargeError) throw new SearchRequestError('The search query is too large.', 413);
    throw new SearchRequestError('Invalid search request.');
  }
}
