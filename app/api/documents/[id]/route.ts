import { NextResponse } from 'next/server';
import { authenticated } from '@/lib/supabase';
import { isUuid } from '@/lib/validation';
import { createRenameHandler } from '@/lib/rename-resource';

type Context = { params: Promise<{ id: string }> };

export const PATCH = createRenameHandler('documents', authenticated);

export async function DELETE(_: Request, { params }: Context) {
  const auth = await authenticated();
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid document.' }, { status: 400 });
  const { data: doc, error } = await auth.db.from('documents').delete().eq('id', id).select('storage_path').maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not delete document. Try again.' }, { status: 500 });
  if (!doc) return NextResponse.json({ error: 'Document not found' }, { status: 404 });
  await auth.db.storage.from('documents').remove([doc.storage_path]).catch(() => {});
  return NextResponse.json({ ok: true });
}
