from collections import OrderedDict
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import hmac
import json
import logging
import math
import os
import threading
import time
import httpx
import pymupdf
from supabase import create_client
from embeddings import SPACE, Embedder, EmbeddingError
from indexing import index_document
from media import AUDIO_SECONDS, MIME_FORMAT, MediaError, media_parts
from pipeline import chunks, gemini_client, normalize, ocr, page_has_content, summarize, summarize_notebook, usable

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
log = logging.getLogger('briefly')
url = os.environ['SUPABASE_URL']
key = os.environ['SUPABASE_SECRET_KEY']
db = create_client(url, key)
ocr_url = os.getenv('XIAOMI_OCR_BASE_URL', 'http://127.0.0.1:8081')
gemini_model = os.getenv('GEMINI_MODEL') or 'gemini-4-hydrogen'
gemini_fallback_model = os.getenv('GEMINI_FALLBACK_MODEL') or 'gemini-3.5-flash-lite'
gemini_key = os.getenv('GEMINI_API_KEY', '')
timeout = float(os.getenv('MODEL_TIMEOUT_SECONDS', '600'))
embedding_url = os.getenv('EMBEDDING_BASE_URL', '').strip()


def _bounded_timeout(raw: str | None, default: float) -> float:
    try:
        value = float(raw or default)
        return value if math.isfinite(value) and 1.0 <= value <= 3600.0 else default
    except ValueError:
        return default


query_timeout = _bounded_timeout(os.getenv('EMBEDDING_TIMEOUT_SECONDS'), 15.0)
query_slot = threading.BoundedSemaphore(1)
health_client = httpx.Client(timeout=2.0, trust_env=False)
ocr_client = httpx.Client(timeout=timeout, trust_env=False)
embedding_query_client = httpx.Client(timeout=query_timeout, trust_env=False)
embedding_job_client = httpx.Client(timeout=timeout, trust_env=False)
EXTRACT_BATCH_SIZE = 16


def _check_lease(lease_lost: threading.Event | None):
    if lease_lost is not None and lease_lost.is_set():
        raise RuntimeError('Lost job lease')


def update_job(job, values):
    return db.table('processing_jobs').update(values).eq('id', job['id']).eq('lease_token', job['lease_token']).execute().data


def heartbeat(job, stop, lease_lost: threading.Event):
    while not stop.wait(60):
        try:
            if not update_job(job, {'lease_until': (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()}):
                log.error('Lost lease for job %s', job['id'])
                lease_lost.set()
                return
        except Exception:
            log.exception('Job heartbeat failed')


def _flush_extracted_pages(doc_id: str, pending_pages: list[tuple[int, str, str, list[str]]], existing: dict, lease_lost: threading.Event | None):
    if not pending_pages:
        return
    _check_lease(lease_lost)
    page_payload = [
        {
            'document_id': doc_id, 'page_number': number, 'extracted_text': text,
            'extraction_method': method, 'processing_status': 'failed', 'error': None,
        }
        for number, text, method, _ in pending_pages
    ]
    page_rows = db.table('pages').upsert(page_payload, on_conflict='document_id,page_number').execute().data
    by_number = {row['page_number']: row for row in page_rows}

    stale_page_ids = [by_number[number]['id'] for number, *_ in pending_pages if number in existing]
    if stale_page_ids:
        db.table('chunks').delete().in_('page_id', stale_page_ids).execute()

    chunk_rows = [
        {'document_id': doc_id, 'page_id': by_number[number]['id'], 'chunk_index': i, 'content': content}
        for number, _, _, page_chunks in pending_pages
        for i, content in enumerate(page_chunks)
    ]
    if chunk_rows:
        db.table('chunks').insert(chunk_rows).execute()

    _check_lease(lease_lost)
    ready_ids = [row['id'] for row in page_rows]
    db.table('pages').update({'processing_status': 'ready'}).in_('id', ready_ids).execute()


def extract(job, doc, lease_lost: threading.Event | None = None):
    _check_lease(lease_lost)
    db.table('documents').update({'status': 'processing', 'error': None}).eq('id', doc['id']).execute()
    data = db.storage.from_('documents').download(doc['storage_path'])
    with pymupdf.open(stream=data, filetype='pdf') as pdf:
        if pdf.is_encrypted:
            raise ValueError('Password-protected PDFs are not supported')
        if len(pdf) > int(os.getenv('MAX_PDF_PAGES', '500')):
            raise ValueError('PDF exceeds the configured page limit')
        db.table('documents').update({'page_count': len(pdf)}).eq('id', doc['id']).execute()
        existing = {p['page_number']: p for p in db.table('pages').select('id,page_number,processing_status').eq('document_id', doc['id']).execute().data}
        failed = []
        pending_pages: list[tuple[int, str, str, list[str]]] = []
        for index, page in enumerate(pdf):
            _check_lease(lease_lost)
            number = index + 1
            if existing.get(number, {}).get('processing_status') == 'ready':
                continue
            try:
                text = normalize(page.get_text('text', sort=True))
                method = 'native'
                if not usable(text):
                    if not page_has_content(page):
                        if not text:
                            method = 'none'
                    else:
                        width, height = page.rect.width, page.rect.height
                        if width <= 0 or height <= 0:
                            raise ValueError('Invalid page dimensions')
                        scale = min(1.5, 4000 / max(width, height), math.sqrt(12000000 / (width * height)))
                        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
                        ocr_text = normalize(ocr(pix.tobytes('png'), ocr_url, timeout, client=ocr_client))
                        if ocr_text:
                            text = ocr_text
                            method = 'ocr'
                        elif not text:
                            method = 'none'
                pending_pages.append((number, text, method, chunks(text)))
                if len(pending_pages) >= EXTRACT_BATCH_SIZE:
                    _flush_extracted_pages(doc['id'], pending_pages, existing, lease_lost)
                    pending_pages.clear()
                log.info('Extracted page %s/%s (%s)', number, len(pdf), method)
            except Exception as exc:
                _flush_extracted_pages(doc['id'], pending_pages, existing, lease_lost)
                pending_pages.clear()
                log.exception('Page %s failed', number)
                failed.append(number)
                db.table('pages').upsert({
                    'document_id': doc['id'], 'page_number': number, 'extracted_text': '',
                    'extraction_method': 'none', 'processing_status': 'failed', 'error': str(exc)[:500],
                }, on_conflict='document_id,page_number').execute()
        _flush_extracted_pages(doc['id'], pending_pages, existing, lease_lost)
    if failed:
        raise RuntimeError('Failed pages: ' + ', '.join(map(str, failed)))
    _check_lease(lease_lost)
    db.table('documents').update({'status': 'ready', 'error': None, 'summary_status': 'queued'}).eq('id', doc['id']).execute()
    db.table('processing_jobs').upsert({
        'document_id': doc['id'], 'kind': 'summary', 'status': 'queued',
        'error': None, 'lease_until': None, 'lease_token': None,
    }, on_conflict='document_id,kind').execute()


def summary(job, doc, lease_lost: threading.Event | None = None):
    _check_lease(lease_lost)
    db.table('documents').update({'summary_status': 'processing', 'summary_error': None}).eq('id', doc['id']).execute()
    pages = db.table('pages').select('extracted_text').eq('document_id', doc['id']).order('page_number').execute().data
    if not gemini_key:
        raise RuntimeError('GEMINI_API_KEY is not configured')
    with gemini_client(gemini_key, timeout) as client:
        content, actual_model = summarize(
            [p['extracted_text'] for p in pages], client=client,
            model=gemini_model, fallback_model=gemini_fallback_model,
        )
    _check_lease(lease_lost)
    db.table('summaries').upsert({'document_id': doc['id'], 'content': content, 'model_name': actual_model}, on_conflict='document_id').execute()
    db.table('documents').update({'summary_status': 'ready', 'summary_error': None}).eq('id', doc['id']).execute()


def embed(job, doc, lease_lost: threading.Event | None = None):
    _check_lease(lease_lost)
    media = doc['source_type'] != 'pdf'
    if not media and doc['status'] != 'ready':
        raise RuntimeError('PDF extraction must finish before indexing')
    start = {'embedding_status': 'processing', 'embedding_error': None}
    done = {'embedding_status': 'ready', 'embedding_error': None}
    if media:
        start.update(status='processing', error=None)
        done.update(status='ready', error=None)
    db.table('documents').update(start).eq('id', doc['id']).execute()
    index_document(db, doc, Embedder(embedding_job_client, embedding_url), lease_lost=lease_lost)
    _check_lease(lease_lost)
    db.table('documents').update(done).eq('id', doc['id']).execute()


# Cache only completed overviews, keyed by notebook and its exact source snapshot.
overview_cache: OrderedDict[tuple[str, str], str] = OrderedDict()
overview_inflight: dict[tuple[str, str], Future[str]] = {}
overview_lock = threading.Lock()


def notebook_overview(notebook_id, sources):
    digest = hashlib.sha256(json.dumps(sources, sort_keys=True).encode()).hexdigest()
    cache_key = (notebook_id, digest)
    with overview_lock:
        if cache_key in overview_cache:
            overview_cache.move_to_end(cache_key)
            return overview_cache[cache_key]
        existing = overview_inflight.get(cache_key)
        if existing is None:
            if len(overview_inflight) >= 4:
                raise RuntimeError('The summary service is busy')
            pending: Future[str] = Future()
            overview_inflight[cache_key] = pending
    if existing is not None:
        return existing.result(timeout=timeout)

    try:
        with gemini_client(gemini_key, timeout) as client:
            content = summarize_notebook(sources, client=client, model=gemini_model, fallback_model=gemini_fallback_model)
        with overview_lock:
            overview_cache[cache_key] = content
            if len(overview_cache) > 32:
                overview_cache.popitem(last=False)
        pending.set_result(content)
        return content
    except Exception as exc:
        pending.set_exception(exc)
        raise
    finally:
        with overview_lock:
            del overview_inflight[cache_key]


class HealthHandler(BaseHTTPRequestHandler):
    def authorized(self, path):
        secret = os.getenv('PROCESSOR_SHARED_SECRET', '')
        if self.path == path and secret and hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + secret):
            return True
        self.send_response(404)
        self.end_headers()
        return False

    def send_json(self, status, value):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass  # The caller may have cancelled a query.

    def query_embedding(self):
        if not embedding_url or not query_slot.acquire(timeout=min(2.0, query_timeout)):
            self.send_json(503, {'error': 'Embedding service is disabled or busy'})
            return
        try:
            try:
                size = int(self.headers.get('Content-Length', '0'))
            except ValueError:
                size = 0
            mime = self.headers.get_content_type()
            if not 0 < size <= (16_000 if mime == 'text/plain' else 4 * 1024 * 1024):
                self.send_json(413, {'error': 'Invalid embedding input size'})
                return
            if mime != 'text/plain' and (mime not in MIME_FORMAT or mime == 'video/mp4'):
                self.send_json(415, {'error': 'Use text, JPEG, PNG, WAV, or MP3 for search'})
                return
            self.connection.settimeout(10)
            data = self.rfile.read(size)
            if len(data) != size:
                self.send_json(400, {'error': 'Incomplete embedding input'})
                return
            model = Embedder(embedding_query_client, embedding_url)
            if mime == 'text/plain':
                text = data.decode('utf-8').strip()
                if not 0 < len(text) <= 4000:
                    raise MediaError('Use a text query of up to 4000 characters')
                vector = model.query(text)
            else:
                # Only search with one image or up to one audio segment.
                parts = list(media_parts(data, mime, AUDIO_SECONDS))
                part, = parts
                vector = model.image(part.data) if part.modality == 'image' else model.audio(part.data)
            self.send_json(200, {'space': SPACE, 'embedding': vector})
        except (ValueError, TimeoutError):
            self.send_json(422, {'error': 'Use valid text, an image, or an audio clip of up to 10 seconds'})
        except EmbeddingError:
            self.send_json(502, {'error': 'Embedding inference failed'})
        except Exception as exc:
            log.warning('Embedding query failed (%s)', type(exc).__name__)
            self.send_json(502, {'error': 'The embedding service could not process this input'})
        finally:
            query_slot.release()

    def do_POST(self):
        if self.path == '/embedding':
            if self.authorized('/embedding'):
                self.query_embedding()
            return
        if not self.authorized('/notebook-overview'):
            return
        if not gemini_key:
            self.send_json(503, {'error': 'Summary service is unavailable'})
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 8 * 1024 * 1024:
                self.send_json(413, {'error': 'Invalid summary input size'})
                return
            payload = json.loads(self.rfile.read(size))
            notebook_id, sources = payload['notebookId'], payload['sources']
            if not isinstance(notebook_id, str) or not isinstance(sources, list) or len(sources) < 2 or not all(
                isinstance(source, dict) and all(isinstance(source.get(field), str) for field in ('id', 'filename', 'content'))
                for source in sources
            ):
                raise ValueError('Invalid summary sources')
        except (KeyError, TypeError, ValueError):
            self.send_json(400, {'error': 'Invalid summary sources'})
            return
        try:
            content = notebook_overview(notebook_id, sources)
        except Exception as exc:
            log.warning('Notebook summary failed (%s)', type(exc).__name__)
            self.send_json(502, {'error': 'Could not create the notebook summary'})
            return
        self.send_json(200, {'content': content})

    def do_GET(self):
        if not self.authorized('/health'):
            return

        def available(base):
            try:
                return health_client.get(base.rstrip('/') + '/health').status_code == 200
            except httpx.HTTPError:
                return False

        if embedding_url:
            with ThreadPoolExecutor(max_workers=2) as pool:
                ocr_check = pool.submit(available, ocr_url)
                emb_check = pool.submit(available, embedding_url)
                ocr_ok, emb_ok = ocr_check.result(), emb_check.result()
        else:
            ocr_ok, emb_ok = available(ocr_url), False

        self.send_json(200, {'worker': True, 'ocr': ocr_ok, 'summary': bool(gemini_key), 'embeddings': emb_ok})

    def log_message(self, format, *args):
        pass


def main():
    if not os.getenv('PROCESSOR_SHARED_SECRET'):
        raise RuntimeError('PROCESSOR_SHARED_SECRET must be configured')
    server = ThreadingHTTPServer((os.getenv('PROCESSOR_HOST', '127.0.0.1'), int(os.getenv('PROCESSOR_PORT', '8000'))), HealthHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    log.info('Worker started; processing one job at a time')
    while True:
        try:
            jobs = db.rpc('claim_job_with_embeddings' if embedding_url else 'claim_job').execute().data
            if not jobs:
                time.sleep(float(os.getenv('POLL_SECONDS', '5')))
                continue
            job = jobs[0]
            stop = threading.Event()
            lease_lost = threading.Event()
            thread = threading.Thread(target=heartbeat, args=(job, stop, lease_lost), daemon=True)
            thread.start()
            docs = []
            try:
                docs = db.table('documents').select('*').eq('id', job['document_id']).execute().data
                if not docs:
                    update_job(job, {'status': 'failed', 'lease_until': None, 'error': 'Document not found'})
                    continue
                {'extract': extract, 'summary': summary, 'embed': embed}[job['kind']](job, docs[0], lease_lost)
                update_job(job, {'status': 'completed', 'lease_until': None, 'error': None})
            except Exception as exc:
                log.exception('Job %s failed', job['id'])
                error = str(exc)[:500]
                if not lease_lost.is_set() and update_job(job, {'status': 'failed', 'lease_until': None, 'error': error}):
                    if job['kind'] == 'embed':
                        fields = {'embedding_status': 'failed', 'embedding_error': error}
                        if docs and docs[0]['source_type'] != 'pdf':
                            fields.update(status='failed', error=error)
                    elif job['kind'] == 'extract':
                        fields = {'status': 'failed', 'error': error}
                    else:
                        fields = {'summary_status': 'failed', 'summary_error': error}
                    db.table('documents').update(fields).eq('id', job['document_id']).execute()
            finally:
                stop.set()
                thread.join(timeout=2)
        except Exception:
            log.exception('Worker polling failed')
            time.sleep(5)

if __name__ == '__main__':
    main()
