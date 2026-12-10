import { NextResponse } from 'next/server';
import { mediaByteRange, mediaForFilename } from '@/lib/media';
import { authenticated } from '@/lib/supabase';
import { isUuid } from '@/lib/validation';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticated();
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid document.' }, { status: 400 });
  const { data: doc } = await auth.db.from('documents').select('storage_path').eq('id', id).maybeSingle();
  if (!doc) return NextResponse.json({ error: 'Document not found' }, { status: 404 });

  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  const pdf = doc.storage_path.endsWith('.pdf');
  const media = pdf ? undefined : mediaForFilename(doc.storage_path);
  headers.set('Content-Type', pdf ? 'application/pdf' : (media?.type ?? 'application/octet-stream'));
  headers.set('Content-Disposition', pdf || media ? 'inline' : 'attachment');

  const seekable = media?.sourceType === 'audio' || media?.sourceType === 'video';
  const rangeHeader = seekable && !request.headers.has('If-Range') ? request.headers.get('Range') : null;
  if (seekable) headers.set('Accept-Ranges', 'bytes');

  // Stream via a short-lived signed URL when available so byte-range seeks don't buffer the entire file.
  const bucket = auth.db.storage.from('documents');
  if (typeof bucket.createSignedUrl === 'function') {
    const { data: signed } = await bucket.createSignedUrl(doc.storage_path, 60);
    if (signed?.signedUrl) {
      const upstream = await fetch(signed.signedUrl, {
        headers: rangeHeader ? { Range: rangeHeader } : undefined,
        signal: request.signal,
        cache: 'no-store',
      });
      if (upstream.ok || upstream.status === 206 || upstream.status === 416) {
        const contentRange = upstream.headers.get('Content-Range');
        const contentLength = upstream.headers.get('Content-Length');
        if (contentRange) headers.set('Content-Range', contentRange);
        if (contentLength) headers.set('Content-Length', contentLength);
        return new Response(upstream.status === 416 ? null : upstream.body, { status: upstream.status, headers });
      }
      await upstream.body?.cancel();
    }
  }

  const { data, error } = await bucket.download(doc.storage_path);
  if (error) return NextResponse.json({ error: 'Could not load file. Try again.' }, { status: 500 });

  if (seekable) {
    const range = mediaByteRange(rangeHeader, data.size);
    if (range === null) {
      headers.set('Content-Range', `bytes */${data.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      const { start, end } = range;
      headers.set('Content-Range', `bytes ${start}-${end}/${data.size}`);
      headers.set('Content-Length', String(end - start + 1));
      return new Response(data.slice(start, end + 1), { status: 206, headers });
    }
  }
  headers.set('Content-Length', String(data.size));
  return new Response(data, { headers });
}
