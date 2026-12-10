import { NextResponse } from 'next/server';
import { embeddingsEnabled } from '@/lib/embedding';
import { mediaForFilename, sniffMedia } from '@/lib/media';
import { BodyTooLargeError, boundedBody, MULTIPART_OVERHEAD_BYTES, sourceUploadLimits } from '@/lib/request-body';
import { authenticated } from '@/lib/supabase';
import { isUuid } from '@/lib/validation';

const failure = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(request: Request) {
  const auth = await authenticated();
  if (!auth) return failure('Unauthorized', 401);
  const enabled = embeddingsEnabled();
  const { pdf: pdfLimit, media: mediaLimit, max: limit } = sourceUploadLimits();
  let form: FormData;
  try {
    form = await boundedBody(request, limit + MULTIPART_OVERHEAD_BYTES).formData();
  } catch (error) {
    return error instanceof BodyTooLargeError
      ? failure(`Select a file no larger than ${Math.round(limit / 1048576)} MB`, 413)
      : failure('Select a file to upload', 400);
  }
  const file = form.get('file');
  const notebook = form.get('notebookId');
  if (!(file instanceof File) || typeof notebook !== 'string') {
    return failure(enabled ? 'A source file and notebook are required' : 'A PDF and notebook are required', 400);
  }
  if (!file.name.trim() || file.name.includes('\0') || !file.name.isWellFormed()) {
    return failure('Select a file with a valid name', 400);
  }
  const filename = file.name.trim().slice(0, 255).toWellFormed();

  const pdf = file.name.toLowerCase().endsWith('.pdf');
  const media = enabled && !pdf ? mediaForFilename(file.name) : undefined;
  if (!pdf && !media && enabled) return failure('Select a PDF, PNG, JPEG, WAV, MP3, or MP4', 400);
  if (!media && (!pdf || !file.size || file.size > pdfLimit)) return failure(`Select a PDF smaller than ${Math.round(pdfLimit / 1048576)} MB`, 400);
  if (media && (!file.size || file.size > mediaLimit)) return failure(`Select media no larger than ${Math.round(mediaLimit / 1048576)} MB`, 400);

  const buffer = Buffer.from(await file.arrayBuffer());
  if (pdf && buffer.subarray(0, 5).toString() !== '%PDF-') return failure('The file is not a valid PDF', 400);
  if (media && sniffMedia(buffer)?.type !== media.type) return failure('The file does not match its supported media extension', 400);

  if (!isUuid(notebook)) return failure('Invalid notebook.', 400);
  const { data: owner } = await auth.db.from('notebooks').select('id').eq('id', notebook).maybeSingle();
  if (!owner) return failure('Notebook not found', 404);
  const path = `${auth.user.id}/${owner.id}/${crypto.randomUUID()}.${media?.extension ?? 'pdf'}`;
  const bucket = auth.db.storage.from('documents');
  const { error: uploadError } = await bucket.upload(path, buffer, { contentType: media?.type ?? 'application/pdf' });
  if (uploadError) return failure('Could not upload source. Try again.', 500);
  const { data, error } = await auth.db.from('documents').insert({
    notebook_id: owner.id, filename, storage_path: path,
    ...(media ? { source_type: media.sourceType } : {}), // PDFs use the database default.
  }).select().single();
  if (error) {
    await bucket.remove([path]).catch(() => {});
    return failure('Could not save source. Try again.', 500);
  }
  return NextResponse.json(data, { status: 201 });
}
