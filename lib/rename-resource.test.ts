import { expect, test } from 'bun:test';
import { createServerClient } from '@supabase/ssr';
import { createRenameHandler } from './rename-resource';

const id = '01234567-89ab-cdef-0123-456789abcdef';
const context = { params: Promise.resolve({ id }) };

function request(body: string) {
  return new Request(`https://example.test/${id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body,
  });
}

function testClient(fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  return createServerClient('https://example.test', 'test-key', {
    cookies: { getAll: () => [], setAll: () => {} },
    global: { fetch: Object.assign(fetch, { preconnect: () => {} }) },
  });
}

for (const { table, field, maxLength } of [
  { table: 'documents', field: 'filename', maxLength: 255 },
  { table: 'conversations', field: 'title', maxLength: 120 },
] as const) {
  const maxName = '𐐀'.repeat(Math.floor(maxLength / 2)) + 'x'.repeat(maxLength % 2);

  test(`${table}: PATCH trims and persists only ${field} for the requested ID`, async () => {
    for (const name of ['x', maxName]) {
      const row = { id, [field]: name };
      const queries: Array<{ path: string; filter: string | null; select: string | null; method?: string; body?: BodyInit | null }> = [];
      const db = testClient(async (input, init) => {
        const url = new URL(String(input));
        queries.push({ path: url.pathname, filter: url.searchParams.get('id'), select: url.searchParams.get('select'), method: init?.method, body: init?.body });
        return Response.json([row]);
      });
      const patch = createRenameHandler(table, async () => ({ db }));
      const response = await patch(request(JSON.stringify({ [field]: `  ${name}\n`, id: 'do not update', storage_path: 'leave untouched' })), context);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(row);
      expect(queries).toEqual([{
        path: `/rest/v1/${table}`, filter: `eq.${id}`, select: `id,${field}`, method: 'PATCH', body: JSON.stringify({ [field]: name }),
      }]);
    }
  });

  test(`${table}: PATCH requires authentication`, async () => {
    const patch = createRenameHandler(table, async () => null);
    const response = await patch(request(JSON.stringify({ [field]: 'A name' })), context);
    expect(response.status).toBe(401);
  });

  test(`${table}: PATCH rejects invalid IDs and invalid or overlong JSON field values without updating`, async () => {
    let queryCount = 0;
    const db = testClient(async () => { queryCount++; return Response.json([]); });
    const patch = createRenameHandler(table, async () => ({ db }));
    expect((await patch(request(JSON.stringify({ [field]: 'A name' })), { params: Promise.resolve({ id: 'bad-id' }) })).status).toBe(400);
    for (const body of ['{', 'null', '{}', JSON.stringify({ [field]: 123 }), JSON.stringify({ [field]: ' \t\n ' }), JSON.stringify({ [field]: 'bad\x00name' }), JSON.stringify({ [field]: `${maxName}x` })]) {
      expect((await patch(request(body), context)).status).toBe(400);
    }
    expect(queryCount).toBe(0);
  });

  test(`${table}: PATCH returns 404 when no row is visible to the authenticated user`, async () => {
    const db = testClient(async () => Response.json([]));
    const patch = createRenameHandler(table, async () => ({ db }));
    const response = await patch(request(JSON.stringify({ [field]: 'A name' })), context);
    expect(response.status).toBe(404);
  });

  test(`${table}: PATCH returns a retryable error without database details`, async () => {
    const db = testClient(async () => Response.json({ message: 'Internal database details' }, { status: 500 }));
    const patch = createRenameHandler(table, async () => ({ db }));
    const response = await patch(request(JSON.stringify({ [field]: 'A name' })), context);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/^Could not rename the \w+\. Try again\.$/) });
  });
}
