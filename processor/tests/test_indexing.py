import io
import json
from types import SimpleNamespace
import wave

import fitz
import pytest

from embeddings import SPACE
from indexing import index_document
from media import MediaError


class LocalDb:
    """PostgREST-shaped test double with an in-memory fixture for reads."""

    def __init__(self, data, **tables):
        self.data = data
        self.storage = self
        self.tables = tables
        self.deletes = []
        self.upserts = []

    def from_(self, bucket):
        assert bucket == 'documents'
        return self

    def download(self, path):
        assert path == 'local-fixture'
        return self.data

    def table(self, name):
        return Query(self, name)


class Query:
    def __init__(self, db, name):
        self.db, self.name = db, name
        self.filters = {}
        self.sort_key = None
        self.window = slice(None)

    def select(self, fields):
        self.action = 'select'
        self.fields = fields.split(',')
        return self

    def eq(self, field, value):
        self.filters[field] = value
        return self

    def order(self, key):
        self.sort_key = key
        return self

    def range(self, start, end):
        self.window = slice(start, end + 1)
        return self

    def delete(self):
        self.action = 'delete'
        return self

    def upsert(self, rows, *, on_conflict):
        self.action = 'upsert'
        self.rows, self.conflict = rows, on_conflict
        return self

    def execute(self):
        if self.action == 'select':
            rows = [r for r in self.db.tables[self.name] if all(r[k] == v for k, v in self.filters.items())]
            if self.sort_key:
                rows.sort(key=lambda r: r[self.sort_key])
            return SimpleNamespace(data=[{k: r[k] for k in self.fields} for r in rows[self.window]])
        assert self.name == 'source_embeddings'
        if self.action == 'delete':
            self.db.deletes.append(self.filters)
        else:
            assert self.conflict == 'document_id,model_space,source_kind,source_index'
            self.db.upserts.extend(self.rows)


class LocalEmbedder:
    def __init__(self):
        self.text_batches = []
        self.image_sizes = []
        self.audio_counts = []

    def passages(self, texts):
        self.text_batches.append(texts)
        return [[float(t.split()[-1])] for t in texts]

    def image(self, jpeg):
        assert jpeg.startswith(b'\xff\xd8\xff')
        pix = fitz.Pixmap(jpeg)
        self.image_sizes.append((pix.width, pix.height))
        return [0.6, 0.8]

    def audio(self, wav):
        with wave.open(io.BytesIO(wav), 'rb') as track:
            self.audio_counts.append(track.getnframes())
        return [0.8, 0.6]


def _document(kind):
    return {'id': 'doc', 'storage_path': 'local-fixture', 'source_type': kind}


def _expected(kind, index, modality, vector, page_id=None, chunk_id=None, start_ms=None, end_ms=None):
    return {
        'document_id': 'doc', 'model_space': SPACE, 'source_kind': kind, 'source_index': index,
        'modality': modality, 'page_id': page_id, 'chunk_id': chunk_id, 'start_ms': start_ms, 'end_ms': end_ms,
        'embedding': vector,
    }


def _index_rows(db):
    assert db.deletes == [{'document_id': 'doc', 'model_space': SPACE}]
    return [dict(row, embedding=json.loads(row['embedding'])) for row in db.upserts]


@pytest.fixture
def pdf_data():
    with fitz.open() as pdf:
        for i, (width, height) in enumerate([(600, 300), (300, 600)], 1):
            pdf.new_page(width=width, height=height).insert_text((20, 20), f'Generated page {i}')
        return pdf.tobytes()


def test_pdf_index_preserves_page_links_and_chunk_order_across_batches(pdf_data):
    pages = [
        {'id': 'other', 'document_id': 'other-doc', 'page_number': 1, 'processing_status': 'ready'},
        {'id': 'p2', 'document_id': 'doc', 'page_number': 2, 'processing_status': 'ready'},
        {'id': 'p1', 'document_id': 'doc', 'page_number': 1, 'processing_status': 'ready'},
    ]
    chunks = [{'id': f'c{i}', 'page_id': 'p1', 'chunk_index': i, 'content': f'passage {i}'} for i in reversed(range(9))]
    chunks.append({'id': 'last', 'page_id': 'p2', 'chunk_index': 0, 'content': 'passage 9'})
    db, embedder = LocalDb(pdf_data, pages=pages, chunks=chunks), LocalEmbedder()

    index_document(db, _document('pdf'), embedder)

    assert embedder.text_batches == [[f'passage {i}' for i in range(8)], ['passage 8'], ['passage 9']]
    assert embedder.image_sizes == [(768, 384), (384, 768)]
    assert _index_rows(db) == [
        *[_expected('pdf_chunk', i, 'text', [float(i)], page_id='p1', chunk_id=f'c{i}') for i in range(9)],
        _expected('pdf_page', 0, 'image', [0.6, 0.8], page_id='p1'),
        _expected('pdf_chunk', 9, 'text', [9.0], page_id='p2', chunk_id='last'),
        _expected('pdf_page', 1, 'image', [0.6, 0.8], page_id='p2'),
    ]


def test_pdf_with_unready_pages_does_not_write_rows(pdf_data):
    db = LocalDb(pdf_data, pages=[{'id': 'p1', 'document_id': 'doc', 'page_number': 1, 'processing_status': 'ready'},
                                  {'id': 'p2', 'document_id': 'doc', 'page_number': 2, 'processing_status': 'pending'}])
    embedder = LocalEmbedder()
    with pytest.raises(RuntimeError, match='finish extraction'):
        index_document(db, _document('pdf'), embedder)
    assert not (db.upserts or embedder.text_batches or embedder.image_sizes)


def test_index_video_stores_frame_and_audio_metadata(video_with_audio, monkeypatch):
    monkeypatch.delenv('MAX_MEDIA_BYTES', raising=False)
    monkeypatch.setenv('MAX_MEDIA_DURATION_SECONDS', '12')
    db, embedder = LocalDb(video_with_audio), LocalEmbedder()

    index_document(db, _document('video'), embedder)

    assert embedder.image_sizes == [(80, 40), (80, 40)]
    assert embedder.audio_counts == [160_000, 32_000]
    assert not embedder.text_batches
    assert _index_rows(db) == [
        _expected('video_frame', 0, 'image', [0.6, 0.8], start_ms=7000),
        _expected('video_frame', 1, 'image', [0.6, 0.8], start_ms=10_000),
        _expected('video_audio', 2, 'audio', [0.8, 0.6], start_ms=0, end_ms=10_000),
        _expected('video_audio', 3, 'audio', [0.8, 0.6], start_ms=10_000, end_ms=12_000),
    ]


@pytest.mark.parametrize(('source_type', 'error'), [('video', 'stored source type'), ('image', 'size limit')])
def test_index_media_checks_source_type_and_byte_budget_before_decoding(source_type, error, monkeypatch):
    monkeypatch.setenv('MAX_MEDIA_BYTES', '8')
    db, embedder = LocalDb(b'\x89PNG\r\n\x1a\ninvalid'), LocalEmbedder()
    with pytest.raises(MediaError, match=error):
        index_document(db, _document(source_type), embedder)
    assert not db.upserts


def test_index_document_aborts_when_lease_is_lost(pdf_data):
    import threading
    lease_lost = threading.Event()
    lease_lost.set()
    db = LocalDb(pdf_data, pages=[{'id': 'p1', 'document_id': 'doc', 'page_number': 1, 'processing_status': 'ready'}], chunks=[])
    with pytest.raises(RuntimeError, match='Lost job lease'):
        index_document(db, _document('pdf'), LocalEmbedder(), lease_lost=lease_lost)
    assert not db.upserts
