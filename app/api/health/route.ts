import { NextResponse } from 'next/server';
import { embeddingsEnabled } from '@/lib/embedding';
import { authenticated } from '@/lib/supabase';
export async function GET(){
 if(!await authenticated()) return NextResponse.json({error:'Unauthorized'},{status:401});
 const enabled = embeddingsEnabled();
 try {
  const response = await fetch(`${(process.env.PYTHON_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '')}/health`, {
   headers: { Authorization: `Bearer ${process.env.PROCESSOR_SHARED_SECRET || ''}` }, signal: AbortSignal.timeout(6000), cache: 'no-store',
  });
  if (!response.ok) throw new Error('Processing service unavailable');
  return NextResponse.json({ ...await response.json(), embeddingsEnabled: enabled });
 } catch {
  return NextResponse.json({ worker: false, ocr: false, summary: false, embeddings: false, embeddingsEnabled: enabled });
 }
}
