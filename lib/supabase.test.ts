import { expect, test } from 'bun:test';
import { createServerClient } from '@supabase/ssr';
import { listNotebooks, loadNotebookDetail } from './supabase';

const notebooks = Array.from({ length: 5 }, (_, index) => ({
  id: `notebook-${5 - index}`,
  title: `Notebook ${5 - index}`,
  user_id: 'test-user',
  created_at: '2026-11-27T00:00:00Z',
  updated_at: '2026-11-27T00:00:00Z',
}));

function testClient(fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  return createServerClient('https://example.test', 'test-key', {
    cookies: { getAll: () => [], setAll: () => {} },
    global: { fetch: Object.assign(fetch, { preconnect: () => {} }) },
  });
}

test('listNotebooks loads past the database row limit in a stable order', async () => {
  const offsets: number[] = [];
  const db = testClient(async (input, init) => {
    const { searchParams } = new URL(String(input));
    const offset = Number(searchParams.get('offset'));
    offsets.push(offset);
    expect(searchParams.get('order')).toBe('created_at.desc,id.desc');
    const page = notebooks.slice(offset, offset + 2);
    return Response.json(page, { headers: {
      'content-range': `${offset}-${offset + page.length - 1}/${new Headers(init?.headers).has('Prefer') ? notebooks.length : '*'}`,
    } });
  });

  expect(await listNotebooks(db, 'switcher')).toEqual({ data: notebooks, error: null });
  expect(offsets).toEqual([0, 2, 4]);
});

test('the dashboard selects the document count for each notebook', async () => {
  const rows = [{ id: 'notebook-1', title: 'Notebook 1', created_at: '2026-11-27T00:00:00Z', documents: [{ count: 3 }] }];
  const db = testClient(async input => {
    expect(new URL(String(input)).searchParams.get('select')).toBe('id,title,created_at,documents(count)');
    return Response.json(rows, { headers: { 'content-range': '0-0/1' } });
  });
  expect(await listNotebooks(db, 'dashboard')).toEqual({ data: rows, error: null });
});

test('listNotebooks reports a later-page error instead of an incomplete library', async () => {
  const db = testClient(async input => {
    if (new URL(String(input)).searchParams.get('offset') === '0') {
      return Response.json(notebooks.slice(0, 1), { headers: { 'content-range': '0-0/5' } });
    }
    return Response.json({ message: 'Could not read page' }, { status: 500 });
  });

  const { data, error } = await listNotebooks(db, 'switcher');
  expect(data).toBeNull();
  expect(error?.message).toBe('Could not read page');
});

test('loadNotebookDetail selects explicit columns and computes overview snapshot', async () => {
  const seenSelects: string[] = [];
  const db = testClient(async input => {
    const url = new URL(String(input));
    seenSelects.push(url.searchParams.get('select') ?? '');
    return Response.json({
      id: 'nb-1',
      title: 'Research',
      documents: [{
        id: 'doc-1', filename: 'paper.pdf', source_type: 'pdf', status: 'ready', error: null,
        summary_status: 'ready', page_count: 4, embedding_status: 'ready', embedding_error: null,
        summaries: { content: 'Paper summary.' },
      }],
      conversations: [{ id: 'conv-1', title: 'Questions' }],
    });
  });

  const { data, error } = await loadNotebookDetail(db, 'nb-1');
  expect(error).toBeNull();
  expect(seenSelects[0]).not.toContain('*');
  expect(data).toMatchObject({
    id: 'nb-1',
    title: 'Research',
    documents: [{ id: 'doc-1', filename: 'paper.pdf', status: 'ready', summary_status: 'ready', page_count: 4 }],
    conversations: [{ id: 'conv-1', title: 'Questions' }],
    overview: { included: 1, pending: 0 },
  });
  expect(data?.overview.revision).toBeString();
});
