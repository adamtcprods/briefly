import { NextResponse } from 'next/server';
import type { supabase } from './supabase';
import { cleanText, isUuid } from './validation';

const resources = {
  documents: { name: 'Document', field: 'filename', label: 'Source name', maxLength: 255 },
  conversations: { name: 'Conversation', field: 'title', label: 'Conversation title', maxLength: 120 },
} as const;

type Context = { params: Promise<{ id: string }> };
type Authenticate = () => Promise<{ db: Awaited<ReturnType<typeof supabase>> } | null>;

export function createRenameHandler(table: keyof typeof resources, authenticate: Authenticate) {
  const { name, field, label, maxLength } = resources[table];
  const resource = name.toLowerCase();
  return async (request: Request, { params }: Context) => {
    const auth = await authenticate();
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: `Invalid ${resource}.` }, { status: 400 });
    const body: unknown = await request.json().catch(() => null);
    const raw = body && typeof body === 'object' ? (body as Record<string, unknown>)[field] : undefined;
    const value = cleanText(raw, maxLength);
    if (!value) return NextResponse.json({ error: `${label} must be 1–${maxLength} characters.` }, { status: 400 });
    const { data, error } = await auth.db.from(table).update({ [field]: value }).eq('id', id).select(`id,${field}`).maybeSingle();
    if (error) return NextResponse.json({ error: `Could not rename the ${resource}. Try again.` }, { status: 500 });
    if (!data) return NextResponse.json({ error: `${name} not found.` }, { status: 404 });
    return NextResponse.json(data);
  };
}
