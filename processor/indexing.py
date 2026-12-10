"""Build source-level embedding rows without altering extraction or summaries."""
import json
import os

import pymupdf

from embeddings import SPACE, Embedder
from media import MAX_IMAGE_SIDE, MediaError, media_parts, media_type


UPSERT_BATCH_SIZE = 64
SOURCE_MIMES = {
    'image': {'image/jpeg', 'image/png'}, 'audio': {'audio/wav', 'audio/mpeg'}, 'video': {'video/mp4'},
}


def row(doc_id, kind, index, modality, vector, *, page_id=None, chunk_id=None, start_ms=None, end_ms=None):
    return {
        'document_id': doc_id, 'model_space': SPACE, 'source_kind': kind, 'source_index': index,
        'modality': modality, 'page_id': page_id, 'chunk_id': chunk_id, 'start_ms': start_ms, 'end_ms': end_ms,
        'embedding': json.dumps(vector, separators=(',', ':')),
    }


def _save(db, rows):
    db.table('source_embeddings').upsert(rows, on_conflict='document_id,model_space,source_kind,source_index').execute()


def _flush(db, pending, *, force=False, lease_lost=None):
    if lease_lost is not None and lease_lost.is_set():
        raise RuntimeError('Lost job lease')
    if pending and (force or len(pending) >= UPSERT_BATCH_SIZE):
        _save(db, pending)
        pending.clear()


def _index_pdf(db, doc, data, embedder, *, lease_lost=None):
    with pymupdf.open(stream=data, filetype='pdf') as pdf:
        pages = db.table('pages').select('id,page_number').eq('document_id', doc['id']).eq(
            'processing_status', 'ready').order('page_number').execute().data
        if len(pages) != len(pdf):
            raise RuntimeError('All PDF pages must finish extraction before indexing')
        chunk_index = 0
        fetch_size = 64
        embed_batch_size = 8
        pending = []
        for page in pages:
            offset = 0
            while True:
                if lease_lost is not None and lease_lost.is_set():
                    raise RuntimeError('Lost job lease')
                passages = db.table('chunks').select('id,content').eq('page_id', page['id']).order(
                    'chunk_index').range(offset, offset + fetch_size - 1).execute().data
                for start in range(0, len(passages), embed_batch_size):
                    if lease_lost is not None and lease_lost.is_set():
                        raise RuntimeError('Lost job lease')
                    batch = passages[start:start + embed_batch_size]
                    vectors = embedder.passages([p['content'] for p in batch])
                    pending.extend(row(doc['id'], 'pdf_chunk', chunk_index + i, 'text', vector,
                                       page_id=page['id'], chunk_id=passage['id'])
                                   for i, (passage, vector) in enumerate(zip(batch, vectors)))
                    _flush(db, pending, lease_lost=lease_lost)
                    chunk_index += len(batch)
                if len(passages) < fetch_size:
                    break
                offset += fetch_size
            number = page['page_number']
            original = pdf[number - 1]
            longest_side = max(original.rect.width, original.rect.height)
            if longest_side <= 0:
                raise ValueError('Invalid PDF page dimensions')
            scale = MAX_IMAGE_SIDE / longest_side
            pix = original.get_pixmap(matrix=pymupdf.Matrix(scale, scale), colorspace=pymupdf.csRGB, alpha=False)
            pending.append(row(doc['id'], 'pdf_page', number - 1, 'image', embedder.image(pix.tobytes('jpeg')),
                               page_id=page['id']))
            _flush(db, pending, lease_lost=lease_lost)
        _flush(db, pending, force=True, lease_lost=lease_lost)


def index_document(db, doc: dict, embedder: Embedder, *, lease_lost=None):
    data = db.storage.from_('documents').download(doc['storage_path'])
    if lease_lost is not None and lease_lost.is_set():
        raise RuntimeError('Lost job lease')
    db.table('source_embeddings').delete().eq('document_id', doc['id']).eq('model_space', SPACE).execute()
    kind = doc['source_type']
    if kind == 'pdf':
        _index_pdf(db, doc, data, embedder, lease_lost=lease_lost)
        return
    mime = media_type(data)
    if mime not in SOURCE_MIMES.get(kind, ()):
        raise MediaError('The file does not match the stored source type')
    if len(data) > int(os.getenv('MAX_MEDIA_BYTES', str(25 * 1024 * 1024))):
        raise MediaError('The file exceeds the configured media size limit')
    duration_limit = min(600, max(1, int(os.getenv('MAX_MEDIA_DURATION_SECONDS', '120'))))
    pending = []
    for i, part in enumerate(media_parts(data, mime, duration_limit)):
        if lease_lost is not None and lease_lost.is_set():
            raise RuntimeError('Lost job lease')
        vector = embedder.image(part.data) if part.modality == 'image' else embedder.audio(part.data)
        pending.append(row(doc['id'], part.kind, i, part.modality, vector, start_ms=part.start_ms, end_ms=part.end_ms))
        _flush(db, pending, lease_lost=lease_lost)
    _flush(db, pending, force=True, lease_lost=lease_lost)
