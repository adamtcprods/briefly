import { NextResponse } from 'next/server';
import { authenticated, loadNotebookDetail } from '@/lib/supabase';
import { overviewSnapshot } from '@/lib/notebook-overview';
import { cleanText, isUuid } from '@/lib/validation';

type Context = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Context) {
  const auth = await authenticated(); if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid notebook.' }, { status: 400 });
  const { data, error } = await loadNotebookDetail(auth.db, id);
  if (error) return NextResponse.json({ error: 'Could not load notebook. Try again.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Notebook not found' }, { status: 404 });
  return NextResponse.json(data);
}

export async function POST(request: Request, { params }: Context) {
  const auth = await authenticated(); if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid notebook.' }, { status: 400 });
  const body = await request.json().catch(() => null);
  if (typeof body?.revision !== 'string') return NextResponse.json({ error: 'A summary revision is required' }, { status: 400 });
  const { data, error } = await auth.db.from('notebooks')
    .select('id,documents(id,filename,source_type,status,summary_status,summaries(content))')
    .eq('id', id)
    .maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not load notebook. Try again.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Notebook not found' }, { status: 404 });
  const { revision, sources } = overviewSnapshot(data.documents);
  if (!revision || revision !== body.revision) return NextResponse.json({ error: 'Notebook sources changed' }, { status: 409 });
  const headers = { 'Cache-Control': 'no-store' };
  if (sources.length === 1) return NextResponse.json({ content: sources[0].content }, { headers });

  const secret = process.env.PROCESSOR_SHARED_SECRET;
  if (!secret) return NextResponse.json({ error: 'Summary service is unavailable' }, { status: 503 });
  try {
    const base = (process.env.PYTHON_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
    const timeoutMs = Number(process.env.MODEL_TIMEOUT_SECONDS || 600) * 1000;
    const response = await fetch(`${base}/notebook-overview`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${secret}` },
      body: JSON.stringify({ notebookId: id, sources }), cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 600_000)]),
    });
    if (!response.ok) throw new Error('Summary service returned an error');
    const { content } = await response.json();
    if (typeof content !== 'string' || !content.trim()) throw new Error('Summary service returned no overview');
    return NextResponse.json({ content }, { headers });
  } catch {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return NextResponse.json({ error: 'Could not create the notebook summary' }, { status: 502, headers });
  }
}

export async function PATCH(request: Request, { params }: Context) {
  const auth = await authenticated(); if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid notebook.' }, { status: 400 });
  const body = await request.json().catch(() => null);
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>).title : undefined;
  const title = cleanText(raw, 120);
  if (!title) return NextResponse.json({ error: 'Title must be 1–120 characters' }, { status: 400 });
  const { data, error } = await auth.db.from('notebooks').update({ title, updated_at: new Date().toISOString() }).eq('id', id).select().maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not save title. Try again.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Notebook not found' }, { status: 404 });
  return NextResponse.json(data);
}

export async function DELETE(_: Request, { params }: Context) {
  const auth = await authenticated(); if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid notebook.' }, { status: 400 });
  const { data: docs, error: readError } = await auth.db.from('documents').select('storage_path').eq('notebook_id', id);
  if (readError) return NextResponse.json({ error: 'Could not delete notebook. Try again.' }, { status: 500 });
  const { data: deleted, error } = await auth.db.from('notebooks').delete().eq('id', id).select('id').maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not delete notebook. Try again.' }, { status: 500 });
  if (!deleted) return NextResponse.json({ error: 'Notebook not found' }, { status: 404 });
  if (docs?.length) {
    await auth.db.storage.from('documents').remove(docs.map(d => d.storage_path)).catch(() => {});
  }
  return NextResponse.json({ ok: true });
}
