const DEFAULT_SOURCE_BYTES = 25 * 1024 * 1024;
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

function fileLimit(value: string | undefined) {
  const limit = Number(value);
  return Number.isSafeInteger(limit + MULTIPART_OVERHEAD_BYTES) && limit > 0 ? limit : DEFAULT_SOURCE_BYTES;
}

export function sourceUploadLimits(env: Record<string, string | undefined> = process.env) {
  const pdf = fileLimit(env.MAX_PDF_BYTES);
  const media = fileLimit(env.MAX_MEDIA_BYTES);
  return { pdf, media, max: env.EMBEDDING_BASE_URL?.trim() ? Math.max(pdf, media) : pdf };
}

export class BodyTooLargeError extends Error {}

// Check both the header and streamed bytes; clients may omit or misstate Content-Length.
export function boundedBody(request: Request, maxBytes: number) {
  if (Number(request.headers.get('Content-Length')) > maxBytes) throw new BodyTooLargeError();
  let bytes = 0;
  const stream = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw new BodyTooLargeError();
      controller.enqueue(chunk);
    },
  }));
  return new Response(stream, { headers: { 'Content-Type': request.headers.get('Content-Type') ?? '' } });
}
