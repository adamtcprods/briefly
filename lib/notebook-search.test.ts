import { expect, test } from 'bun:test';
import { mediaByteRange, sniffMedia } from './media';
import { parseNotebookQuery, parseNotebookSearch } from './notebook-search';
import { sourceUploadLimits } from './request-body';

const url = 'http://localhost/search';
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=', 'base64'));

function json(body: unknown) {
  return new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

test('unified notebook search accepts bounded literal phrases without interpreting punctuation', async () => {
  expect(await parseNotebookQuery(json({ query: '  30%_growth  ' }))).toBe('30%_growth');
  for (const query of ['', '  ', 'x'.repeat(301), null, 'a\x00b']) {
    await expect(parseNotebookQuery(json({ query }))).rejects.toMatchObject({ status: 400 });
  }
  await expect(parseNotebookQuery(json({ query: 'x'.repeat(5000) }))).rejects.toMatchObject({ status: 413 });
  const request = new Request(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'text' });
  await expect(parseNotebookQuery(request)).rejects.toMatchObject({ status: 415 });
});

test('parses text queries with a cross-modal target filter', async () => {
  expect(await parseNotebookSearch(json({ query: '  a red planet  ', modality: 'audio', limit: 6 }))).toEqual({
    input: { type: 'text/plain', body: 'a red planet' }, modality: 'audio', limit: 6,
  });
  await expect(parseNotebookSearch(json({ query: '  ' }))).rejects.toMatchObject({ status: 400 });
  await expect(parseNotebookSearch(json({ query: 'bad\x00query' }))).rejects.toMatchObject({ status: 400 });
  await expect(parseNotebookSearch(json({ query: 'mars', modality: 'video' }))).rejects.toMatchObject({ status: 400 });
  await expect(parseNotebookSearch(json({ query: 'mars', limit: 21 }))).rejects.toMatchObject({ status: 400 });
});

test('sniffs query files instead of trusting their names or declared MIME types', async () => {
  const form = new FormData();
  form.set('file', new File([png], 'not-really.mp3', { type: 'audio/mpeg' }));
  form.set('modality', 'text');
  const result = await parseNotebookSearch(new Request(url, { method: 'POST', body: form }));
  expect(result.input.type).toBe('image/png');
  expect(result).toMatchObject({ modality: 'text', limit: 8 });
  expect(sniffMedia(Uint8Array.of(0x89, 0x50, 0x4e, 0x47))).toBeUndefined();
  form.set('file', new File(['plain text'], 'fake.png', { type: 'image/png' }));
  await expect(parseNotebookSearch(new Request(url, { method: 'POST', body: form }))).rejects.toMatchObject({ status: 400 });
});

test('rejects oversized bytes even without a declared Content-Length', async () => {
  const request = json({ query: 'x'.repeat(33 * 1024) });
  expect(request.headers.has('Content-Length')).toBe(false);
  await expect(parseNotebookSearch(request)).rejects.toMatchObject({ status: 413 });
});

test('upload limits keep the auth proxy and file routes in agreement', () => {
  const env = { MAX_PDF_BYTES: '10485760', MAX_MEDIA_BYTES: '26214400' };
  expect(sourceUploadLimits(env)).toEqual({ pdf: 10485760, media: 26214400, max: 10485760 });
  expect(sourceUploadLimits({ ...env, EMBEDDING_BASE_URL: 'http://model.test' }).max).toBe(26214400);
  expect(sourceUploadLimits({ MAX_PDF_BYTES: '-1' }).pdf).toBe(26214400);
});

test('media ranges support seeking and do not read beyond the file', () => {
  expect(mediaByteRange('bytes=8-12', 10)).toEqual({ start: 8, end: 9 });
  expect(mediaByteRange('bytes=-4', 10)).toEqual({ start: 6, end: 9 });
  expect(mediaByteRange('bytes=7-', 10)).toEqual({ start: 7, end: 9 });
  expect(mediaByteRange('bytes=10-', 10)).toBeNull();
  expect(mediaByteRange('bytes=0-1,5-6', 10)).toBeUndefined();
});
