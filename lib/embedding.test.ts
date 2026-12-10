import { expect, test } from 'bun:test';
import { EMBEDDING_DIMENSION, EMBEDDING_SPACE, queryEmbedding } from './embedding';

const env = {
  EMBEDDING_BASE_URL: 'http://model.test',
  PYTHON_SERVICE_URL: 'http://processor.test/',
  PROCESSOR_SHARED_SECRET: 'test-secret',
};
const embedding = Array.from({ length: EMBEDDING_DIMENSION }, (_, i) => Number(i === 0));

test('disabled semantic search does not call inference', async () => {
  expect(await queryEmbedding({ type: 'text/plain', body: 'mars' }, {
    env: {}, fetcher: async () => { throw new Error('unexpected fetch'); },
  })).toBeNull();
});

test('query inference authenticates to the worker and preserves the model space', async () => {
  const body = Uint8Array.of(1, 2, 3).buffer;
  expect(await queryEmbedding({ type: 'image/png', body }, {
    env,
    fetcher: async (url, init) => {
      expect(url).toBe('http://processor.test/embedding');
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('error');
      expect(init.body).toBe(body);
      expect(new Headers(init.headers).get('Content-Type')).toBe('image/png');
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer test-secret');
      return Response.json({ space: EMBEDDING_SPACE, embedding });
    },
  })).toEqual({ space: EMBEDDING_SPACE, query_embedding: JSON.stringify(embedding) });
});

test('query inference rejects incompatible spaces and invalid vectors', async () => {
  for (const payload of [
    { space: 'other', embedding },
    { space: EMBEDDING_SPACE, embedding: [1] },
    { space: EMBEDDING_SPACE, embedding: embedding.map(() => 0) },
    { space: EMBEDDING_SPACE, embedding: [null, ...embedding.slice(1)] },
  ]) {
    const result = queryEmbedding({ type: 'text/plain', body: 'test' }, {
      env, fetcher: async () => Response.json(payload),
    });
    await expect(result).rejects.toMatchObject({ status: 502 });
  }
});

test('query inference propagates caller aborts instead of reporting unavailable', async () => {
  const controller = new AbortController();
  await expect(queryEmbedding({ type: 'text/plain', body: 'test' }, {
    env, signal: controller.signal, fetcher: async (_url, { signal }) => {
      controller.abort();
      signal?.throwIfAborted();
      throw new Error('expected abort');
    },
  })).rejects.toMatchObject({ name: 'AbortError' });
});
