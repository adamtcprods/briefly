import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';

function authResponse(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return authResponse({ error: 'Invalid request' }, 400);
  const { email, password, action = 'signin' } = body as Record<string, unknown>;
  if (action !== 'signin' && action !== 'signup' && action !== 'signout') {
    return authResponse({ error: 'Invalid auth action' }, 400);
  }
  const db = await supabase();
  if (action === 'signout') { await db.auth.signOut(); return authResponse({ ok: true }); }
  if (typeof email !== 'string' || typeof password !== 'string') return authResponse({ error: 'Email and password are required' }, 400);
  const { data, error } = action === 'signup' ? await db.auth.signUp({ email, password }) : await db.auth.signInWithPassword({ email, password });
  if (error) return authResponse({ error: error.message }, 400);
  return authResponse({ ok: true, confirmation: !data.session });
}
