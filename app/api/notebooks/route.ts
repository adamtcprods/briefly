import { NextResponse } from 'next/server';
import { authenticated, listNotebooks } from '@/lib/supabase';
import { cleanText } from '@/lib/validation';
export async function GET() {
  const auth = await authenticated(); if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { data, error } = await listNotebooks(auth.db, 'switcher');
  return NextResponse.json(error ? { error: 'Could not load notebooks. Try again.' } : data, { status: error ? 500 : 200 });
}
export async function POST(request: Request) {
  const auth = await authenticated(); if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>).title : undefined;
  const title = cleanText(raw, 120);
  if (!title) return NextResponse.json({ error: 'Title must be 1–120 characters' }, { status: 400 });
  const { data, error } = await auth.db.from('notebooks').insert({ title, user_id: auth.user.id }).select().single();
  return NextResponse.json(error ? { error: 'Could not create notebook. Try again.' } : data, { status: error ? 500 : 201 });
}
