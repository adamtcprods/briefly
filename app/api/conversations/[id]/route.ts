import { NextResponse } from 'next/server';
import { authenticated } from '@/lib/supabase';
import { isUuid } from '@/lib/validation';
import { createRenameHandler } from '@/lib/rename-resource';

type Context = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params }: Context) {
  const auth = await authenticated();
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid conversation.' }, { status: 400 });
  const { data: conversation } = await auth.db.from('conversations').select('id').eq('id', id).maybeSingle();
  if (!conversation) return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 });
  const { data, error } = await auth.db.from('messages').select('id,role,content,citations').eq('conversation_id', id).order('created_at').order('id');
  if (error) return NextResponse.json({ error: 'Could not open the conversation. Try again.' }, { status: 500 });
  return NextResponse.json(data);
}

export const PATCH = createRenameHandler('conversations', authenticated);

export async function DELETE(_: Request, { params }: Context) {
  const auth = await authenticated();
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid conversation.' }, { status: 400 });
  const { data, error } = await auth.db.from('conversations').delete().eq('id', id).select('id').maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not delete the conversation. Try again.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Conversation not found.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
