import { NextResponse } from 'next/server';
import { authenticated } from '@/lib/supabase';
import { isUuid } from '@/lib/validation';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticated();
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid document.' }, { status: 400 });
  const { kind } = await request.json().catch(() => null) ?? {};
  if (!['extract', 'summary', 'embed'].includes(kind)) return NextResponse.json({ error: 'Invalid retry type' }, { status: 400 });
  const { error } = await auth.db.rpc('retry_document', { d: id, k: kind });
  return NextResponse.json(error ? { error: error.message } : { ok: true }, { status: error ? 400 : 200 });
}
